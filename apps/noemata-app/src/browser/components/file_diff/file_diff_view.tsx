import { Box, Text } from '@chakra-ui/react';
import { useEffect, useRef, useState } from 'react';
import type * as Monaco from 'monaco-editor';
import { EDITOR_VIEW_OPTIONS } from '../../editor/editor_view_options.ts';
import type { NoemataEditorTheme } from '../../editor/editor.tsx';
import { useEditorTheme } from '../../ui/editor/use_editor_theme.ts';
import { fileDiffColors } from './file_diff_colors.ts';

/** The tallest the view grows before its content scrolls, in pixels (24rem). */
const MAX_HEIGHT = 384;

/** The Monaco theme of the diff view. Its colors are replaced when the app's theme changes. */
const THEME_NAME = 'noemata-file-diff';

/** Defines the diff view's theme from the app's editor theme and makes it Monaco's theme. */
function applyTheme(monaco: typeof Monaco, theme: NoemataEditorTheme): void {
  monaco.editor.defineTheme(THEME_NAME, {
    base: theme.base,
    inherit: true,
    rules: theme.rules ?? [],
    colors: { ...theme.colors, ...fileDiffColors(theme.colors?.['editor.background']) },
  });
  monaco.editor.setTheme(THEME_NAME);
}

/** The width of the bar that marks a changed line in the gutter. */
const BAR = 'inset 2px 0 0';

/** Up and down chevrons used as a mask for Monaco's unfold glyph. */
const UNFOLD_ICON = `url("data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m7 15 5 5 5-5"/><path d="m7 9 5-5 5 5"/></svg>',
)}")`;

/** Styles Monaco's changed-line gutters and hidden-line row. */
const MONACO_CSS = {
  '& .gutter-insert': {
    background: 'transparent !important',
    boxShadow: `${BAR} {colors.green.solid}`,
  },
  // Monaco fills the whole gutter beside removed lines; use a bar to match added lines.
  '& .margin-view-zones > .gutter-delete': { display: 'none !important' },
  '& .inline-deleted-margin-view-zone': {
    background: 'transparent !important',
    boxShadow: `${BAR} {colors.red.solid}`,
  },
  // The inline view keeps the original editor's gutter beside the modified editor.
  '& .editor.original': { visibility: 'hidden !important' },
  '& .diff-hidden-lines, & .diff-hidden-lines *': { fontFamily: 'body' },
  '& .diff-hidden-lines': { fontSize: 'sm !important' },
  // Preserve Monaco's handle height while preventing pointer resizing at the row edges.
  '& .diff-hidden-lines .top, & .diff-hidden-lines .bottom': {
    boxSizing: 'content-box',
    pointerEvents: 'none',
  },
  '& .diff-hidden-lines .center': {
    position: 'relative',
    boxShadow: 'none',
    color: 'fg.muted',
    cursor: 'pointer',
    _hover: { color: 'fg' },
  },
  '& .diff-hidden-lines .center > div': { lineHeight: 'short' },
  // The icon sits at the end of the gutter, beside the line count.
  '& .diff-hidden-lines .center > div:first-child': {
    justifyContent: 'flex-end !important',
    paddingEnd: 'sm',
  },
  '& .diff-hidden-lines .center a': { display: 'flex', alignItems: 'center' },
  '& .diff-hidden-lines .center a .codicon': {
    boxSize: '3.5',
    backgroundColor: 'currentColor',
    mask: `${UNFOLD_ICON} center / contain no-repeat`,
    '&::before': { content: 'none' },
  },
  // Stretch the hidden-line control over the row.
  '& .diff-hidden-lines .center a::after': { content: '""', position: 'absolute', inset: '0' },
  // Hide the breadcrumb that Monaco puts after the line count.
  '& .diff-hidden-lines .center > div:last-child > :not(:first-child)': {
    display: 'none !important',
  },
} as const;

/** Returns Monaco's language for the path's file extension. */
function languageOf(path: string): string {
  if (path.endsWith('.json')) {
    return 'json';
  }
  if (path.endsWith('.sql')) {
    return 'sql';
  }
  if (path.endsWith('.md')) {
    return 'markdown';
  }
  return 'plaintext';
}

/**
 * Shows a read-only inline diff when both versions exist. Shows the available
 * file when only one version exists. Loads Monaco when the view mounts.
 */
export function FileDiffView({
  path,
  before,
  after,
}: {
  path: string;
  /** The earlier version, or `null` when it has no file at the path. */
  before: string | null;
  /** The later version, or `null` when it has no file at the path. */
  after: string | null;
}) {
  const container = useRef<HTMLDivElement | null>(null);
  const theme = useEditorTheme();
  const [monaco, setMonaco] = useState<typeof Monaco | null>(null);
  const [failed, setFailed] = useState(false);
  // Monaco reports the content height after laying out the models.
  const [height, setHeight] = useState(0);

  // The theme is applied on its own, so a change of the app's theme does not rebuild the editor.
  useEffect(() => {
    if (monaco !== null) {
      applyTheme(monaco, theme);
    }
  }, [monaco, theme]);

  useEffect(() => {
    let disposed = false;
    let dispose = () => {};
    void import('../../editor/monaco_setup.ts')
      .then(({ ensureMonaco }) => ensureMonaco())
      .then((loaded) => {
        const element = container.current;
        if (disposed || element === null) {
          return;
        }
        setMonaco(loaded);
        const options = {
          ...EDITOR_VIEW_OPTIONS,
          readOnly: true,
          theme: THEME_NAME,
        } satisfies Monaco.editor.IStandaloneEditorConstructionOptions;
        const language = languageOf(path);
        const models = [before, after].flatMap((text) =>
          text === null ? [] : [loaded.editor.createModel(text, language)],
        );
        // The editor whose content height the view takes.
        let sized: Monaco.editor.ICodeEditor;
        let editor: Monaco.IDisposable;
        if (models.length === 2) {
          // Inline, because the page column is too narrow for two columns of JSON.
          const diff = loaded.editor.createDiffEditor(element, {
            ...options,
            renderSideBySide: false,
            originalEditable: false,
            renderOverviewRuler: false,
            diffWordWrap: 'on',
            renderIndicators: false,
            renderMarginRevertIcon: false,
            renderGutterMenu: false,
            hideUnchangedRegions: {
              enabled: true,
              contextLineCount: 3,
              minimumLineCount: 3,
              revealLineCount: 20,
            },
          });
          // Hide the original editor's line numbers to keep one column.
          diff.getOriginalEditor().updateOptions({ lineNumbers: 'off', lineDecorationsWidth: 0 });
          diff.setModel({ original: models[0]!, modified: models[1]! });
          // The inline diff draws the removed lines inside the modified editor.
          sized = diff.getModifiedEditor();
          editor = diff;
        } else {
          sized = loaded.editor.create(element, { ...options, model: models[0] ?? null });
          editor = sized;
        }
        const fit = () => setHeight(Math.min(sized.getContentHeight(), MAX_HEIGHT));
        const resized = sized.onDidContentSizeChange(fit);
        fit();
        dispose = () => {
          resized.dispose();
          editor.dispose();
          models.forEach((model) => model.dispose());
        };
      })
      .catch(() => setFailed(true));
    return () => {
      disposed = true;
      dispose();
    };
  }, [path, before, after]);

  if (failed) {
    return (
      <Text color="fg.muted" padding="md">
        The editor could not be loaded.
      </Text>
    );
  }
  return (
    <Box
      ref={container}
      style={{ height }}
      // Animate height changes as Monaco lays out the content.
      transitionProperty="height"
      transitionDuration="moderate"
      transitionTimingFunction="ease-out"
      css={MONACO_CSS}
    />
  );
}
