/* eslint-disable no-console */
import type * as Y from 'yjs';
import { Box, Spinner } from '@chakra-ui/react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type * as Monaco from 'monaco-editor';
import type { JSONSchemaType } from '@noemata/tinyschema';
import { EDITOR_VIEW_OPTIONS } from './editor_view_options.ts';
import { ensureMonaco } from './monaco_setup.ts';
import { MINIMAL_GUTTER_WIDTH, MINIMAL_LINE_HEIGHT } from './minimal.ts';
import { useYjsDoc } from './use_yjs_doc.ts';
import {
  completionSourceRegistry,
  ensureCompletionProvider,
  type EditorCompletionSource,
} from './completion.ts';
import { extractSchemaRef, resolveRelativeSchemaUri } from './json_schema_ref.ts';
import { resolveRevealRange, type EditorRevealTarget } from './reveal_target.ts';

/** Monaco language of an editor model. `plaintext` shows no diagnostics. */
export type EditorLanguage = 'json' | 'markdown' | 'sql' | 'xml' | 'plaintext';

/** Model URI extension Monaco infers the language from, per editor language. */
const LANGUAGE_EXTENSION: Record<EditorLanguage, string> = {
  json: 'json',
  markdown: 'md',
  sql: 'sql',
  xml: 'xml',
  plaintext: 'txt',
};

export interface NoemataEditorTheme {
  base: 'vs' | 'vs-dark' | 'hc-black' | 'hc-light';
  colors?: Record<string, string>;
  rules?: Array<{
    token: string;
    foreground?: string;
    background?: string;
    fontStyle?: string;
  }>;
}

/** The app's mono font (Chakra `--font-mono`). A literal so Monaco's glyph
 *  metrics resolve it directly rather than through an unresolved CSS var. */

const MINIMAL_EDITOR_CLASS = 'nm-minimal-editor';

const ERROR_STYLE_ELEMENT_ID = 'noemata-editor-error-styles';

/**
 * Styling for the error markers' gutter icon; injected once for the app. The
 * colour tracks `fg.error` so it matches the squiggle the editor theme paints
 * from the same token in either color mode.
 */
function ensureErrorStyles(): void {
  if (document.getElementById(ERROR_STYLE_ELEMENT_ID)) {
    return;
  }
  const style = document.createElement('style');
  style.id = ERROR_STYLE_ELEMENT_ID;
  style.textContent = `
    .monaco-editor .noemata-editor-error-icon.codicon {
      color: var(--chakra-colors-fg-error);
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 14px;
    }
  `;
  document.head.appendChild(style);
}

/** Idle time after the last edit before deferred diagnostics are shown again. */
const DIAGNOSTICS_DELAY_MS = 600;

/**
 * Fade the active-line band in when it appears. With
 * `renderLineHighlightOnlyWhenFocus`, Monaco *adds* the overlay element on focus
 * and *removes* it on blur — so a `transition` never fires; a keyframe that runs
 * on insertion is the only thing that animates it. Scoped to minimal editors and
 * disabled under reduced motion.
 */
const MINIMAL_EDITOR_CSS = `
@keyframes nm-editor-line-fade { from { opacity: 0 } to { opacity: 1 } }
.${MINIMAL_EDITOR_CLASS} .monaco-editor .view-overlays .current-line {
  animation: nm-editor-line-fade var(--chakra-durations-fast, 120ms) ease-out;
}
@media (prefers-reduced-motion: reduce) {
  .${MINIMAL_EDITOR_CLASS} .monaco-editor .view-overlays .current-line { animation: none; }
}
`;

export interface EditorProps {
  language?: EditorLanguage;
  schema?: JSONSchemaType;
  theme?: NoemataEditorTheme;
  doc: Y.Doc;
  /**
   * Persist the document (⌘S). The buffer is reformatted first (see
   * {@link runFormatDocument}), so the saved text is the formatted text the user
   * sees — VS Code-style "format on save".
   */
  onSave?(): void;
  /** Runs the cell now (Cmd/Ctrl+Enter). Used by embedded notebook cells. */
  onRun?(): void;
  /** Called when the editor loses focus (e.g. to run pending edits on blur). */
  onBlur?(): void;
  /** Render the content non-editable (e.g. a notebook block in view mode). */
  readOnly?: boolean;
  /**
   * Compact, chromeless layout for an embedded source (e.g. a notebook block's
   * JSON): no line numbers or folding, a slim gutter, and a matching top padding.
   */
  minimal?: boolean;
  /**
   * Auto-size the editor to its content, up to this many lines; beyond it the
   * editor keeps this height and scrolls internally. Driven by Monaco's content
   * height, so wrapped lines count. When set, the editor owns its height (the
   * host should not impose a fixed one).
   */
  autoGrowMaxLines?: number;
  /**
   * Focus generation counter. The editor focuses itself whenever this value
   * changes. Pass an incrementing number to focus on demand.
   */
  focusGeneration?: number;
  /**
   * Supplies context-aware completions for string values in the JSON document
   * (e.g. SQL columns/values for a frame's query-text fields). Resolved against
   * the schema + surrounding context by the caller; the editor only locates the
   * string under the cursor. Omit for plain JSON editing.
   */
  completionSource?: EditorCompletionSource;
  /** Character offset to move the cursor to when focused via `focusGeneration`. */
  initialCursorOffset?: number;
  /**
   * A 1-based line (or line range) to scroll into view and select when focused
   * via `focusGeneration` — e.g. opening a file at line 24, or 24:27. Takes
   * precedence over {@link initialCursorOffset} when both are set.
   */
  revealTarget?: EditorRevealTarget;
  /** Called when Backspace is pressed while the content is empty. */
  onBackspaceEmpty?(): void;
  /** Called when ArrowUp is pressed on the first line — to escape upward. */
  onArrowOutOfTop?(): void;
  /** Called when ArrowDown is pressed on the last line — to escape downward. */
  onArrowOutOfBottom?(): void;
  /** Called when Cmd/Ctrl+Z is pressed with nothing left to undo in the editor. */
  onUndoBeyondStart?(): void;
  /**
   * Called right after the editor focuses itself in response to a
   * {@link focusGeneration} change. Lets a host treat focus as a one-shot
   * request it can mark consumed, so a later bare re-mount doesn't re-focus
   * (and steal focus from elsewhere).
   */
  onFocused?(): void;
}

type JsonSchemaEntry = {
  uri: string;
  schema: JSONSchemaType;
};

// Monaco JSON schema configuration is global, so we maintain a registry to avoid
// multiple Editor instances clobbering each other.
const jsonSchemaRegistry = new Map<string, JsonSchemaEntry>();

/**
 * Collapse the per-model registry into Monaco's schema list, deduped by schema
 * id: documents sharing a `$schema` (e.g. several open frames) register the same
 * id, so their `fileMatch` patterns are merged onto one entry rather than
 * emitting colliding duplicates.
 */
function jsonSchemaArray(): Array<{ uri: string; fileMatch: string[]; schema: JSONSchemaType }> {
  const byUri = new Map<string, { uri: string; fileMatch: string[]; schema: JSONSchemaType }>();
  for (const [fileMatch, entry] of jsonSchemaRegistry) {
    const existing = byUri.get(entry.uri);
    if (existing) {
      existing.fileMatch.push(fileMatch);
    } else {
      byUri.set(entry.uri, { uri: entry.uri, fileMatch: [fileMatch], schema: entry.schema });
    }
  }
  return [...byUri.values()];
}

function applyJsonDiagnostics(monaco: typeof Monaco): void {
  monaco.languages.json.jsonDefaults.setDiagnosticsOptions({
    validate: true,
    enableSchemaRequest: false,
    schemaValidation: 'error',
    // Schemas are supplied in-memory by id; a document's own `$schema` (e.g. a
    // frame's project-relative path) is mapped to its in-memory schema below, so
    // an unresolved one shouldn't surface a warning on every file.
    schemaRequest: 'ignore',
    schemas: jsonSchemaArray(),
  });
}

/**
 * Reformat the whole model with its language's document formatter — the same
 * provider that backs `formatOnPaste`/`formatOnType`. Because the formatter is
 * chosen by the model's language, this never round-trips through `JSON.parse`,
 * so comments and trailing commas survive: correct for JSON today and a
 * comment-bearing JSONC mode later.
 *
 * Best-effort: a language with no registered formatter (SQL, Markdown) or a
 * broken document resolves to a no-op without throwing, and any failure is
 * swallowed — formatting must never block the save that follows.
 */
async function runFormatDocument(instance: Monaco.editor.IStandaloneCodeEditor): Promise<void> {
  try {
    await instance.getAction('editor.action.formatDocument')?.run();
  } catch {
    // Fall through to save regardless.
  }
}

let themeCounter = 0;

/** How long Monaco may take to (re)mount before a spinner is worth showing. */
const LOADING_SPINNER_DELAY_MS = 300;

/**
 * Placeholder shown while the Monaco runtime chunk loads. It renders nothing
 * until {@link LOADING_SPINNER_DELAY_MS} passes, so a fast re-mount (e.g. a
 * collapsed cell re-expanding once the runtime is loaded) shows nothing, while a
 * genuinely slow first load still gets a spinner.
 */
function DeferredEditorLoading() {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShow(true), LOADING_SPINNER_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <Box height="100%" display="grid" placeItems="center">
      {show ? <Spinner size="sm" color="fg.muted" /> : null}
    </Box>
  );
}

export function Editor(props: EditorProps) {
  // Hold the bundled Monaco once its chunk resolves; the editor is created only
  // afterwards, with the loading placeholder showing meanwhile.
  const [monaco, setMonaco] = useState<typeof Monaco | null>(null);
  useEffect(() => {
    let cancelled = false;
    ensureMonaco()
      .then((instance) => {
        if (!cancelled) {
          setMonaco(instance);
        }
      })
      .catch((error: unknown) => {
        // The loader resets its cache on failure, so a later re-mount retries;
        // log rather than leave an unhandled rejection (the editor stays on its
        // loading placeholder meanwhile).
        if (!cancelled) {
          console.error('Monaco failed to load', error);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const id = useId();
  const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const mountedMonacoRef = useRef<typeof Monaco | null>(null);
  const [editorInstance, setEditorInstance] = useState<Monaco.editor.IStandaloneCodeEditor | null>(
    null,
  );
  const lineDecorationIdsRef = useRef<string[]>([]);
  // Diagnostics are deferred while typing in an editable embedded block (see the
  // defer effect below); this gates whether error decorations are shown.
  const diagnosticsVisibleRef = useRef(true);
  const diagnosticsTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Embedded (minimal) editors don't show the custom gutter error icon / line
  // band — they'd crowd a small cell and don't add a hover the native squiggle
  // doesn't already give.
  const minimalRef = useRef(props.minimal);
  useEffect(() => {
    minimalRef.current = props.minimal;
  });
  const glyphClickDisposableRef = useRef<Monaco.IDisposable | null>(null);
  const lineDecorationHoverDisposableRef = useRef<Monaco.IDisposable | null>(null);
  const lineDecorationLeaveDisposableRef = useRef<Monaco.IDisposable | null>(null);
  const lastHoveredDecorationLineRef = useRef<number | null>(null);

  // Auto-grow: the editor sizes itself to its content height, clamped to
  // `autoGrowMaxLines`. Seeded to one minimal line so it doesn't flash at zero
  // height before Monaco first measures.
  const autoGrowMaxLines = props.autoGrowMaxLines;
  const autoGrowRef = useRef(autoGrowMaxLines);
  useEffect(() => {
    autoGrowRef.current = autoGrowMaxLines;
  });
  const autoGrowDisposableRef = useRef<Monaco.IDisposable | null>(null);
  const [autoHeight, setAutoHeight] = useState(MINIMAL_LINE_HEIGHT + MINIMAL_GUTTER_WIDTH);

  const language = props.language ?? 'json';

  const modelPath = useMemo(() => {
    // Must be stable and unique so fileMatch can target this editor instance.
    // The extension drives Monaco's language for the model (e.g. `.sql`).
    const safe = id.replaceAll(':', '_');
    return `inmemory://model/editor_${safe}.${LANGUAGE_EXTENSION[language]}`;
  }, [id, language]);

  const themeJson = useMemo(() => JSON.stringify(props.theme), [props.theme]);

  const resolvedTheme = useMemo<NoemataEditorTheme>(
    () => (themeJson ? (JSON.parse(themeJson) as NoemataEditorTheme) : { base: 'vs' }),
    [themeJson],
  );

  const themeName = useMemo(() => {
    void resolvedTheme;
    return `noemata-editor-${++themeCounter}`;
  }, [resolvedTheme]);

  useEffect(() => {
    if (!monaco) return;
    monaco.editor.defineTheme(themeName, {
      base: resolvedTheme.base,
      inherit: true,
      rules: resolvedTheme.rules ?? [],
      colors: resolvedTheme.colors ?? {},
    });
    monaco.editor.setTheme(themeName);
  }, [monaco, themeName, resolvedTheme]);

  const applyErrorDecorations = useCallback((markers: Monaco.editor.IMarker[]) => {
    const editor = editorRef.current;
    const instance = mountedMonacoRef.current;
    if (!editor || !instance) return;

    const errorMarkers =
      diagnosticsVisibleRef.current && !minimalRef.current
        ? markers.filter((marker) => marker.severity === instance.MarkerSeverity.Error)
        : [];

    lineDecorationIdsRef.current = editor.deltaDecorations(
      lineDecorationIdsRef.current,
      errorMarkers.map((marker) => ({
        range: new instance.Range(
          marker.startLineNumber,
          marker.startColumn,
          marker.endLineNumber,
          marker.endColumn,
        ),
        options: {
          linesDecorationsClassName: 'codicon codicon-error noemata-editor-error-icon',
        },
      })),
    );
  }, []);

  const handleMount = useCallback(
    (editor: Monaco.editor.IStandaloneCodeEditor, instance: typeof Monaco) => {
      editorRef.current = editor;
      mountedMonacoRef.current = instance;
      setEditorInstance(editor);

      // Monaco measures glyph widths up front; a web font (Google Sans Code)
      // that finishes loading after mount leaves the caret/selection misaligned
      // until a remeasure.
      void document.fonts?.ready.then(() => instance.editor.remeasureFonts());

      const getErrorMarkerOnLine = (line: number) => {
        const model = editor.getModel();
        if (!model) return null;
        const markers = instance.editor
          .getModelMarkers({ resource: model.uri })
          .filter((marker) => marker.severity === instance.MarkerSeverity.Error);
        return markers.find(
          (marker) => marker.startLineNumber <= line && marker.endLineNumber >= line,
        );
      };

      const showMarkerPopover = (line: number) => {
        const markerOnLine = getErrorMarkerOnLine(line);
        if (!markerOnLine) return;

        editor.setPosition({
          lineNumber: markerOnLine.startLineNumber,
          column: markerOnLine.startColumn,
        });
        void editor.getAction('editor.action.showHover')?.run();
      };

      const hideMarkerPopover = () => {
        void editor.getAction('closeMarkersNavigation')?.run();
        void editor.getAction('editor.action.hideHover')?.run();
      };

      // Clicking the gutter error icon opens the same marker hover as "View Problem".
      glyphClickDisposableRef.current?.dispose?.();
      glyphClickDisposableRef.current = editor.onMouseDown(
        (event: Monaco.editor.IEditorMouseEvent) => {
          if (event.target.type !== instance.editor.MouseTargetType.GUTTER_LINE_DECORATIONS) return;
          const line = event.target.position?.lineNumber;
          if (!line) return;
          editor.focus();
          showMarkerPopover(line);
        },
      );

      lineDecorationHoverDisposableRef.current?.dispose?.();
      lineDecorationHoverDisposableRef.current = editor.onMouseMove(
        (event: Monaco.editor.IEditorMouseEvent) => {
          if (event.target.type !== instance.editor.MouseTargetType.GUTTER_LINE_DECORATIONS) {
            lastHoveredDecorationLineRef.current = null;
            hideMarkerPopover();
            return;
          }
          const line = event.target.position?.lineNumber;
          if (!line) {
            hideMarkerPopover();
            return;
          }
          if (lastHoveredDecorationLineRef.current === line) return;
          lastHoveredDecorationLineRef.current = line;
          showMarkerPopover(line);
        },
      );

      lineDecorationLeaveDisposableRef.current?.dispose?.();
      lineDecorationLeaveDisposableRef.current = editor.onMouseLeave(() => {
        lastHoveredDecorationLineRef.current = null;
        hideMarkerPopover();
      });

      // Auto-grow: track content height, clamped to `autoGrowMaxLines`. Set here
      // (a mount callback, not an effect) so the initial measure is allowed to
      // set state, and it stays in sync as the content changes.
      const maxLines = autoGrowRef.current;
      if (maxLines) {
        const lineHeight = editor.getOption(instance.editor.EditorOption.lineHeight);
        const topPadding = minimalRef.current ? MINIMAL_GUTTER_WIDTH : 0;
        const cap = maxLines * lineHeight + topPadding;
        const syncHeight = () => setAutoHeight(Math.min(editor.getContentHeight(), cap));
        syncHeight();
        autoGrowDisposableRef.current?.dispose?.();
        autoGrowDisposableRef.current = editor.onDidContentSizeChange(syncHeight);
      }
    },
    [],
  );

  useEffect(() => {
    return () => {
      glyphClickDisposableRef.current?.dispose?.();
      lineDecorationHoverDisposableRef.current?.dispose?.();
      lineDecorationLeaveDisposableRef.current?.dispose?.();
      autoGrowDisposableRef.current?.dispose?.();
    };
  }, []);

  const doc = props.doc;
  useEffect(() => {
    if (!monaco) return;
    if (props.language !== 'json') return;

    if (props.schema) {
      // Register the schema under the id the document's own `$schema` resolves
      // to, so the JSON worker honours it. Without this, a document with a
      // `$schema` (every frame file has one) makes the worker resolve only that
      // reference — an unfetchable project-relative path — and ignore the schema
      // we supply by `fileMatch`, silently disabling validation and completion.
      const ref = extractSchemaRef(doc.getText('root').toString());
      const refUri = ref ? resolveRelativeSchemaUri(modelPath, ref) : undefined;
      jsonSchemaRegistry.set(modelPath, {
        uri: refUri ?? `inmemory://schema/${modelPath.replace('inmemory://model/', '')}`,
        schema: props.schema,
      });
    } else {
      jsonSchemaRegistry.delete(modelPath);
    }
    applyJsonDiagnostics(monaco);

    return () => {
      jsonSchemaRegistry.delete(modelPath);
      applyJsonDiagnostics(monaco);
    };
  }, [monaco, modelPath, props.language, props.schema, doc]);

  useEffect(() => {
    if (!monaco) return;
    ensureCompletionProvider(monaco);

    const key = monaco.Uri.parse(modelPath).toString();
    if (props.completionSource) {
      completionSourceRegistry.set(key, props.completionSource);
    } else {
      completionSourceRegistry.delete(key);
    }

    return () => {
      completionSourceRegistry.delete(key);
    };
  }, [monaco, modelPath, props.completionSource]);

  const handleValidate = useCallback(
    (markers: Monaco.editor.IMarker[]) => {
      applyErrorDecorations(markers);
      // While diagnostics are deferred (typing), stay quiet — don't log on every
      // keystroke.
      if (markers.length === 0 || !diagnosticsVisibleRef.current) return;
      console.group('[Editor] JSON validation markers');
      for (const marker of markers) {
        console.log({
          message: marker.message,
          severity: marker.severity,
          line: marker.startLineNumber,
          column: marker.startColumn,
          endLine: marker.endLineNumber,
          endColumn: marker.endColumn,
          source: typeof marker.source === 'string' ? marker.source : undefined,
          code:
            typeof marker.code === 'string'
              ? marker.code
              : typeof marker.code === 'object' && marker.code !== null
                ? marker.code.value
                : undefined,
        });
      }
      console.groupEnd();
    },
    [applyErrorDecorations],
  );

  useYjsDoc({
    doc: props.doc,
    editor: editorInstance,
    monaco: monaco,
  });

  const onSave = props.onSave;

  useEffect(() => {
    if (!editorInstance || !monaco || !onSave) return;

    const disposable = editorInstance.addAction({
      id: 'noemata-editor-save',
      label: 'Save',
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
      run: async () => {
        // Format first so its edits flow through the Yjs binding into the doc
        // before the host reads the buffer to persist it (WYSIWYG save).
        await runFormatDocument(editorInstance);
        onSave();
      },
    });

    return () => {
      disposable.dispose();
    };
  }, [editorInstance, monaco, onSave]);

  // Cmd/Ctrl+Enter (run) is handled in the key-down handler below rather than as
  // an editor action, so it can `preventDefault` Monaco's built-in "insert line
  // below" and never leave a stray newline.
  const onRun = props.onRun;

  const onBlur = props.onBlur;

  useEffect(() => {
    if (!editorInstance || !onBlur) return;
    const disposable = editorInstance.onDidBlurEditorWidget(() => onBlur());
    return () => disposable.dispose();
  }, [editorInstance, onBlur]);

  // The single source of validation feedback: error decorations plus the
  // diagnostics log. Only a language service produces markers, so this is inert
  // for SQL and Markdown.
  useEffect(() => {
    if (!monaco) return;

    const uri = monaco.Uri.parse(modelPath);
    handleValidate(monaco.editor.getModelMarkers({ resource: uri }));

    const markersSubscription = monaco.editor.onDidChangeMarkers(
      (changedUris: readonly Monaco.Uri[]) => {
        const changed = changedUris.some((u) => String(u) === String(uri));
        if (!changed) return;
        handleValidate(monaco.editor.getModelMarkers({ resource: uri }));
      },
    );

    return () => {
      markersSubscription.dispose();
      if (editorRef.current) {
        lineDecorationIdsRef.current = editorRef.current.deltaDecorations(
          lineDecorationIdsRef.current,
          [],
        );
      }
    };
  }, [handleValidate, monaco, modelPath]);

  // Focus the editor when the generation counter changes, optionally revealing a
  // target: a line/range to scroll into view and select (e.g. opening a file at
  // 24:27), or a character offset (e.g. inside a prefilled block's empty inner
  // block). The line-based target wins when both are set.
  const initialCursorOffset = props.initialCursorOffset;
  const revealTarget = props.revealTarget;
  const onFocused = props.onFocused;
  useEffect(() => {
    if (props.focusGeneration === undefined || !editorInstance) {
      return;
    }
    editorInstance.focus();
    const model = editorInstance.getModel();
    if (revealTarget && model) {
      const range = resolveRevealRange(revealTarget, model.getLineCount(), (line) =>
        model.getLineMaxColumn(line),
      );
      editorInstance.setSelection(range);
      editorInstance.revealRangeInCenterIfOutsideViewport(range);
    } else if (initialCursorOffset !== undefined) {
      const position = model?.getPositionAt(initialCursorOffset);
      if (position) {
        editorInstance.setPosition(position);
        editorInstance.revealPositionInCenterIfOutsideViewport(position);
      }
    }
    onFocused?.();
    // The targets are read at focus time; focusGeneration drives re-runs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.focusGeneration, editorInstance]);

  // Keys that bubble up to the host (e.g. an embedded block in a notebook) so
  // the surrounding editor can take over at the edges: Backspace when empty,
  // Arrow at the top/bottom line, and Undo with nothing left to undo here.
  const { onBackspaceEmpty, onArrowOutOfTop, onArrowOutOfBottom, onUndoBeyondStart } = props;
  useEffect(() => {
    if (!editorInstance || !monaco) return;
    const keyDown = editorInstance.onKeyDown((event) => {
      const model = editorInstance.getModel();
      const position = editorInstance.getPosition();
      if (onRun && event.keyCode === monaco.KeyCode.Enter && (event.metaKey || event.ctrlKey)) {
        // Run only — suppress Monaco's default "insert line below" so no newline
        // is left behind (block and SQL cells alike).
        event.preventDefault();
        event.stopPropagation();
        onRun();
      } else if (onBackspaceEmpty && event.keyCode === monaco.KeyCode.Backspace) {
        if (model && model.getValue().length === 0) {
          event.preventDefault();
          event.stopPropagation();
          onBackspaceEmpty();
        }
      } else if (onArrowOutOfTop && event.keyCode === monaco.KeyCode.UpArrow && !event.shiftKey) {
        if (position?.lineNumber === 1) {
          event.preventDefault();
          event.stopPropagation();
          onArrowOutOfTop();
        }
      } else if (
        onArrowOutOfBottom &&
        event.keyCode === monaco.KeyCode.DownArrow &&
        !event.shiftKey
      ) {
        if (model && position?.lineNumber === model.getLineCount()) {
          event.preventDefault();
          event.stopPropagation();
          onArrowOutOfBottom();
        }
      }
    });

    // Cmd/Ctrl+Z: undo within the editor, but once there's nothing left to undo
    // hand off to the host (e.g. to undo the block's creation).
    const undoDisposable = onUndoBeyondStart
      ? editorInstance.addAction({
          id: 'noemata-editor-undo-passthrough',
          label: 'Undo',
          keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyZ],
          run: (instance) => {
            const model = instance.getModel();
            const before = model?.getAlternativeVersionId();
            instance.trigger('keyboard', 'undo', null);
            if (model && model.getAlternativeVersionId() === before) {
              onUndoBeyondStart();
            }
          },
        })
      : undefined;

    return () => {
      keyDown.dispose();
      undoDisposable?.dispose();
    };
  }, [
    editorInstance,
    monaco,
    onRun,
    onBackspaceEmpty,
    onArrowOutOfTop,
    onArrowOutOfBottom,
    onUndoBeyondStart,
  ]);

  // Defer diagnostics while actively typing in an editable embedded block, so a
  // half-written block isn't a wall of red: hide the error decorations and
  // squiggles on each edit, and show them again once typing pauses.
  const deferDiagnostics = Boolean(props.minimal) && !props.readOnly;
  useEffect(() => {
    if (!deferDiagnostics || !editorInstance || !monaco) return;
    const model = editorInstance.getModel();
    if (!model) return;

    const setVisible = (visible: boolean) => {
      diagnosticsVisibleRef.current = visible;
      editorInstance.updateOptions({ renderValidationDecorations: visible ? 'on' : 'off' });
      applyErrorDecorations(monaco.editor.getModelMarkers({ resource: model.uri }));
    };

    const disposable = editorInstance.onDidChangeModelContent(() => {
      setVisible(false);
      clearTimeout(diagnosticsTimerRef.current);
      diagnosticsTimerRef.current = setTimeout(() => setVisible(true), DIAGNOSTICS_DELAY_MS);
    });

    return () => {
      disposable.dispose();
      clearTimeout(diagnosticsTimerRef.current);
      diagnosticsVisibleRef.current = true;
    };
  }, [deferDiagnostics, editorInstance, monaco, applyErrorDecorations]);

  // Memoised so a stable reference is passed to Monaco — otherwise it re-applies
  // options on every render, clobbering the `renderValidationDecorations` toggle
  // the defer-diagnostics effect drives.
  const minimal = props.minimal;
  const readOnly = props.readOnly;
  const editorOptions = useMemo<Monaco.editor.IStandaloneEditorConstructionOptions>(
    () => ({
      ...EDITOR_VIEW_OPTIONS,
      readOnly: readOnly ?? false,
      lineNumbers: minimal ? 'off' : 'on',
      folding: !minimal,
      padding: minimal ? { top: MINIMAL_GUTTER_WIDTH } : undefined,
      lineHeight: minimal ? MINIMAL_LINE_HEIGHT : undefined,
      formatOnType: true,
      formatOnPaste: true,
      detectIndentation: false,
      insertSpaces: true,
      tabSize: 2,
      // Rainbow brackets fight the quiet, embedded look of minimal mode —
      // let braces take the theme's delimiter color instead.
      bracketPairColorization: {
        enabled: !minimal,
      },
      quickSuggestions: {
        other: true,
        comments: false,
        strings: true,
      },
      suggestOnTriggerCharacters: true,
      hover: {
        sticky: false,
      },
      ...(minimal ? { lineDecorationsWidth: MINIMAL_GUTTER_WIDTH } : {}),
      tabCompletion: 'on',
      acceptSuggestionOnEnter: 'on',
      renderValidationDecorations: 'on',
    }),
    [minimal, readOnly],
  );

  // Read at creation time only, so changing either reconfigures the existing
  // editor (below) rather than tearing it down and rebuilding it.
  const editorOptionsRef = useRef(editorOptions);
  const themeNameRef = useRef(themeName);
  useEffect(() => {
    editorOptionsRef.current = editorOptions;
    themeNameRef.current = themeName;
  });

  // Create the editor once Monaco has loaded, and recreate it whenever the model
  // identity changes — `modelPath` carries the language in its extension, and
  // the Yjs binding is established per editor instance, so swapping the model
  // underneath a live editor would leave the document unbound.
  useEffect(() => {
    const container = containerRef.current;
    if (!monaco || !container) return;

    ensureErrorStyles();

    const uri = monaco.Uri.parse(modelPath);
    // A model can outlive its editor across a fast recreate (StrictMode's
    // double-invoke, HMR), and `createModel` throws on a duplicate URI.
    monaco.editor.getModel(uri)?.dispose();
    const model = monaco.editor.createModel('', language, uri);
    const editor = monaco.editor.create(container, {
      ...editorOptionsRef.current,
      model,
      theme: themeNameRef.current,
    });

    handleMount(editor, monaco);

    return () => {
      editor.dispose();
      model.dispose();
      editorRef.current = null;
      mountedMonacoRef.current = null;
      setEditorInstance(null);
    };
  }, [monaco, modelPath, language, handleMount]);

  useEffect(() => {
    editorInstance?.updateOptions(editorOptions);
  }, [editorInstance, editorOptions]);

  const height = autoGrowMaxLines ? `${autoHeight}px` : '100%';

  return (
    <Box height={height} className={props.minimal ? MINIMAL_EDITOR_CLASS : undefined}>
      {props.minimal ? <style>{MINIMAL_EDITOR_CSS}</style> : null}
      {monaco ? (
        <Box ref={containerRef} height="100%" />
      ) : (
        // Defer the spinner so a fast re-mount shows nothing while a slow first
        // load still indicates progress (see DeferredEditorLoading).
        <DeferredEditorLoading />
      )}
    </Box>
  );
}
