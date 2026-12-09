import type * as Monaco from 'monaco-editor';
import { findNodeAtOffset, getNodePath, getNodeValue, parseTree, type Node } from 'jsonc-parser';

/**
 * A request for completions at a string value inside the edited JSON document.
 * Frames-agnostic: the editor locates the string under the cursor and reports
 * where it sits; the source decides whether (and what) to suggest.
 */
interface EditorCompletionRequest {
  /** JSON path to the string node, outermost first (object keys and array indices). */
  path: ReadonlyArray<string | number>;
  /** The parsed value of the whole document, for schema/union disambiguation. */
  value: unknown;
  /** The raw text between the string's quotes. */
  text: string;
  /** Cursor offset into {@link text}, 0-based UTF-16. */
  cursor: number;
  signal: AbortSignal;
}

/** One suggestion. `range` is shared across the result, not per item. */
interface EditorCompletionItem {
  label: string;
  insertText: string;
  /** A coarse category used only to pick an icon; unknown values fall back. */
  kind?: string;
  detail?: string;
  /** Caret offset into {@link insertText} after accepting; defaults to its end. */
  cursorOffset?: number;
}

interface EditorCompletionResult {
  items: ReadonlyArray<EditorCompletionItem>;
  /** Replacement span within the field text (0-based offsets into the request `text`). */
  range: { start: number; end: number };
}

export type EditorCompletionSource = (
  request: EditorCompletionRequest,
) => Promise<EditorCompletionResult | null>;

/** The string-value position under a cursor, resolved from a JSON document. */
export interface CompletionTarget {
  path: ReadonlyArray<string | number>;
  /** Whole-document value, for schema/union disambiguation. */
  value: unknown;
  /** Raw text between the string's quotes. */
  text: string;
  /** Cursor offset into {@link text}. */
  cursor: number;
  /** Document offset of the string's first content char (after the opening quote). */
  contentStart: number;
}

/**
 * Resolve the JSON string value at `offset` into a {@link CompletionTarget}, or
 * `null` when the offset isn't inside a string value (it's on whitespace, a
 * number, or a property key). Pure and Monaco-free — shared by the editor
 * provider and tests so both agree on where a position maps.
 */
export function resolveCompletionTarget(
  documentText: string,
  offset: number,
): CompletionTarget | null {
  const root = parseTree(documentText);
  if (!root) {
    return null;
  }
  const located = locateStringNode(root, documentText, offset);
  return located ? { ...located, value: getNodeValue(root) } : null;
}

type StringNodeTarget = Omit<CompletionTarget, 'value'>;

/**
 * Locate the JSON string node containing `offset` and report its path + inner
 * coordinates, without materializing the document value (the caller supplies it,
 * often from a cache). Returns `null` for non-string nodes, property keys, and
 * positions on either quote.
 */
function locateStringNode(
  root: Node,
  documentText: string,
  offset: number,
): StringNodeTarget | null {
  const node = findNodeAtOffset(root, offset, true);
  if (!node || node.type !== 'string' || isPropertyKey(node)) {
    return null;
  }
  // Content lives strictly between the quotes.
  const contentStart = node.offset + 1;
  const contentEnd = node.offset + node.length - 1;
  if (offset < contentStart || offset > contentEnd) {
    return null;
  }
  return {
    path: getNodePath(node),
    text: documentText.slice(contentStart, contentEnd),
    cursor: offset - contentStart,
    contentStart,
  };
}

/**
 * Per-model completion sources, keyed by `model.uri.toString()`. Populated by
 * `Editor` instances; read by the single shared provider. Mirrors the editor's
 * JSON-schema registry pattern (Monaco's provider registration is global).
 */
export const completionSourceRegistry = new Map<string, EditorCompletionSource>();

const registeredInstances = new WeakSet<typeof Monaco>();

interface ParsedModel {
  version: number;
  root: Node | undefined;
  value: unknown;
}

/**
 * Parsed-document cache keyed by model. Resolving a completion needs both the
 * node tree (to locate the string) and the whole-document value (for schema
 * narrowing), each a full pass. Monaco can invoke the provider several times at
 * the same document version (re-trigger, filtering, the `incomplete` re-query);
 * caching by `getVersionId()` parses + materializes a given state at most once
 * instead of on every invocation. The `WeakMap` lets entries die with the model.
 */
const parseCache = new WeakMap<Monaco.editor.ITextModel, ParsedModel>();

function parseModel(model: Monaco.editor.ITextModel): ParsedModel {
  const version = model.getVersionId();
  const cached = parseCache.get(model);
  if (cached && cached.version === version) {
    return cached;
  }
  const root = parseTree(model.getValue());
  const entry: ParsedModel = { version, root, value: root ? getNodeValue(root) : undefined };
  parseCache.set(model, entry);
  return entry;
}

/**
 * Register the shared JSON completion provider on a Monaco instance, once. The
 * provider resolves the string under the cursor, delegates to the model's
 * registered {@link EditorCompletionSource}, and maps the result back to Monaco
 * completion items. Returns immediately when no source is registered for the
 * model, so non-query editors are unaffected.
 */
export function ensureCompletionProvider(monaco: typeof Monaco): void {
  if (registeredInstances.has(monaco)) {
    return;
  }
  registeredInstances.add(monaco);

  monaco.languages.registerCompletionItemProvider('json', {
    triggerCharacters: ['.', ' ', '(', ',', '"', '_'],
    async provideCompletionItems(model, position, _context, token) {
      const source = completionSourceRegistry.get(model.uri.toString());
      if (!source) {
        return { suggestions: [] };
      }

      const { root, value } = parseModel(model);
      if (!root) {
        return { suggestions: [] };
      }

      const offset = model.getOffsetAt(position);
      const target = locateStringNode(root, model.getValue(), offset);
      if (!target) {
        return { suggestions: [] };
      }
      const { path, text, cursor, contentStart } = target;
      const signal = abortSignalFromToken(token);

      let result: EditorCompletionResult | null;
      try {
        result = await source({ path, value, text, cursor, signal });
      } catch (error) {
        if (!token.isCancellationRequested) {
          // eslint-disable-next-line no-console
          console.error('[editor] completion source failed', error);
        }
        return { suggestions: [] };
      }
      if (!result || token.isCancellationRequested) {
        return { suggestions: [] };
      }

      const start = model.getPositionAt(contentStart + result.range.start);
      const end = model.getPositionAt(contentStart + result.range.end);
      const range = new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column);
      // Keep our engine the sole filter/sorter: a shared filterText (the span's
      // current text) stops Monaco from re-filtering, and an index sortText
      // preserves the engine's ordering.
      const filterText = text.slice(result.range.start, result.range.end);

      const suggestions = result.items.map((item, index) => {
        const snippet = toSnippet(item, monaco);
        return {
          label: item.label,
          kind: toMonacoKind(monaco, item.kind),
          detail: item.detail,
          range,
          filterText,
          sortText: index.toString().padStart(6, '0'),
          ...snippet,
        };
      });

      return { suggestions, incomplete: true };
    },
  });
}

function isPropertyKey(node: Node): boolean {
  return node.parent?.type === 'property' && node.parent.children?.[0] === node;
}

/** Build an `AbortSignal` that fires when Monaco cancels the request. */
function abortSignalFromToken(token: Monaco.CancellationToken): AbortSignal {
  const controller = new AbortController();
  if (token.isCancellationRequested) {
    controller.abort();
  } else {
    token.onCancellationRequested(() => controller.abort());
  }
  return controller.signal;
}

/**
 * Render an item as plain `insertText`, or as a snippet placing the caret at
 * `cursorOffset` (e.g. inside a function's parens) when it isn't at the end.
 */
function toSnippet(
  item: EditorCompletionItem,
  monaco: typeof Monaco,
): { insertText: string } | { insertText: string; insertTextRules: number } {
  const { insertText, cursorOffset } = item;
  if (cursorOffset === undefined || cursorOffset >= insertText.length) {
    return { insertText };
  }
  const escape = (part: string) => part.replace(/[\\$}]/g, '\\$&');
  const snippet = `${escape(insertText.slice(0, cursorOffset))}$0${escape(insertText.slice(cursorOffset))}`;
  return {
    insertText: snippet,
    insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
  };
}

function toMonacoKind(
  monaco: typeof Monaco,
  kind: string | undefined,
): Monaco.languages.CompletionItemKind {
  const kinds = monaco.languages.CompletionItemKind;
  switch (kind) {
    case 'column':
      return kinds.Field;
    case 'table':
    case 'cte':
    case 'subquery_alias':
      return kinds.Class;
    case 'function':
    case 'aggregate':
    case 'table_function':
      return kinds.Function;
    case 'value':
      return kinds.Value;
    case 'keyword':
    case 'post_lhs_operator':
    case 'post_rhs_operator':
      return kinds.Keyword;
    case 'data_type':
      return kinds.TypeParameter;
    default:
      return kinds.Text;
  }
}
