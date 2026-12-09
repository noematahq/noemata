import {
  type Node as JsoncNode,
  type ParseError,
  parseTree,
  printParseErrorCode,
} from 'jsonc-parser';

/**
 * Source location of a fragment in the original text.
 */
export interface FragmentSourceLocation {
  /** RFC 6901 JSON pointer relative to the root of the document. */
  pointer: string;
  /** Byte offset of the fragment's opening `{` in the source text. */
  offset: number;
  /** Length of the fragment's source slice (closing `}` inclusive). */
  length: number;
  /** 1-based line number of the fragment's start. */
  line: number;
  /** 1-based column number of the fragment's start. */
  column: number;
}

/**
 * The first parse error of a document's source. The `kind` says what the
 * document holds:
 *
 * - `jsonc`: the source is valid apart from comments or trailing commas, and
 *   the document holds its whole value.
 * - `incomplete`: the source ends before its value does.
 * - `invalid`: the source has another error, such as a missing comma or an
 *   unknown token.
 *
 * For `incomplete` and `invalid`, the document holds the part of the value
 * that the parser recovered.
 */
export interface JSONSyntaxError {
  kind: 'jsonc' | 'incomplete' | 'invalid';
  /** The parser's error code and position, e.g. `ValueExpected at line 2, column 1`. */
  detail: string;
}

const decoder = new TextDecoder();

/** The parse that materializes a document; a location read parses the source again with the same options. */
const STRICT_PARSE = { disallowComments: true, allowTrailingComma: false } as const;

interface JSONDocumentConstructor<T, Self extends JSONDocument<T>> {
  new (sourceText: string): Self;
  _fromText<T2, Self2 extends JSONDocument<T2>>(
    this: JSONDocumentConstructor<T2, Self2>,
    contents: Uint8Array | string,
    preMaterialize?: (doc: Self2) => void,
  ): Self2;
}

/**
 * Generic JSON document with source-location tracking. Holds the parsed
 * JS object alongside per-pointer line/column info derived from the
 * original text. Subclasses extend with domain-specific behavior (e.g.
 * fragment-key tracking, ref normalization) by overriding the
 * {@link onObjectMaterialized} hook.
 *
 * Construction is split into `new Subclass(text)` followed by an
 * explicit materialize pass so subclass field initializers fire
 * **before** materialize runs and any hook it invokes.
 */
export class JSONDocument<T> {
  document!: T;

  protected sourceText: string | null;
  protected disposed = false;
  private sourceSyntaxError: JSONSyntaxError | null = null;

  /**
   * The source location of every pointer, built from {@link sourceText} on the
   * first location or snippet read and then held for the document's lifetime.
   * `null` until that read, so a document that never reports a location, such
   * as one that a workflow runner loads, holds no index: across the 107
   * documents of a runner with every shipped pack, the index took 4.7 MiB.
   */
  #locations: Map<string, FragmentSourceLocation> | null = null;

  /** Pointer aliases in the order they were recorded; {@link #locations} includes them. */
  readonly #aliases: { pointer: string; alias: string }[] = [];

  /**
   * Line-start offsets into {@link sourceText}, for mapping an offset to a
   * line and slicing a line back out. Computed on the first read and then held
   * for the document's lifetime: the source text never changes (an edit
   * produces a new document), and without it every snippet re-scans the whole
   * file, which the debug panel pays per inspectable per rebuild.
   */
  #lineOffsets: number[] | null = null;

  protected constructor(sourceText: string) {
    this.sourceText = sourceText;
  }

  protected static _fromText<T, Self extends JSONDocument<T>>(
    this: JSONDocumentConstructor<T, Self>,
    contents: Uint8Array | string,
    preMaterialize?: (doc: Self) => void,
  ): Self {
    const text = typeof contents === 'string' ? contents : decoder.decode(contents);
    // The parser builds the tree past comments and trailing commas, so the
    // runtime accepts JSONC. It also reports them as errors, and validation
    // turns those errors into issues.
    const errors: ParseError[] = [];
    const tree = parseTree(text, errors, STRICT_PARSE);
    if (!tree) {
      throw new Error('Failed to parse document: empty or invalid JSON');
    }
    const doc = new this(text);
    doc.sourceSyntaxError = errors.length === 0 ? null : doc.classifySyntaxErrors(text, errors);
    preMaterialize?.(doc);
    doc.document = doc.materialize(tree, '') as T;
    return doc;
  }

  protected static _fromDocument<T, Self extends JSONDocument<T>>(
    this: JSONDocumentConstructor<T, Self>,
    document: T,
    preMaterialize?: (doc: Self) => void,
  ): Self {
    return this._fromText(JSON.stringify(document, null, 2), preMaterialize);
  }

  /** Look up the source location (offset/line/column) for a pointer. */
  getLocation(pointer: string): FragmentSourceLocation | undefined {
    return this.#locationIndex()?.get(pointer);
  }

  /**
   * Makes the locations at and below `pointer` also readable under `alias`,
   * with `alias` in place of the `pointer` prefix.
   */
  protected aliasLocations(pointer: string, alias: string): void {
    this.#aliases.push({ pointer, alias });
    if (this.#locations !== null) {
      copyAliasedPointers(this.#locations, pointer, alias);
    }
  }

  /** {@link #locations}, built on the first call; `null` after {@link dispose}. */
  #locationIndex(): Map<string, FragmentSourceLocation> | null {
    if (this.sourceText === null) {
      return null;
    }
    if (this.#locations === null) {
      const locations = new Map<string, FragmentSourceLocation>();
      const tree = parseTree(this.sourceText, [], STRICT_PARSE);
      if (tree !== undefined) {
        recordLocations(tree, '', this.#offsets(), locations);
      }
      for (const { pointer, alias } of this.#aliases) {
        copyAliasedPointers(locations, pointer, alias);
      }
      this.#locations = locations;
    }
    return this.#locations;
  }

  #offsets(): number[] {
    this.#lineOffsets ??= computeLineOffsets(this.getSourceText());
    return this.#lineOffsets;
  }

  getSourceText(): string {
    if (this.sourceText === null) {
      throw new Error('FileDocument has been disposed');
    }
    return this.sourceText;
  }

  /** The first parse error of the source, or `null` when the source is strict JSON. */
  syntaxError(): JSONSyntaxError | null {
    return this.sourceSyntaxError;
  }

  /**
   * Classifies the errors of the strict parse by parsing the source again with
   * comments and trailing commas allowed. Only a source with errors is parsed
   * twice. When the second parse also fails, the source is `incomplete` if its
   * first error is at the end of the source, and `invalid` otherwise.
   */
  private classifySyntaxErrors(text: string, strict: readonly ParseError[]): JSONSyntaxError {
    const tolerant: ParseError[] = [];
    parseTree(text, tolerant, { disallowComments: false, allowTrailingComma: true });
    const first = tolerant[0] ?? strict[0]!;
    const { line, column } = positionFromOffset(first.offset, this.#offsets());
    const detail = `${printParseErrorCode(first.error)} at line ${line}, column ${column}`;
    if (tolerant.length === 0) {
      return { kind: 'jsonc', detail };
    }
    return { kind: first.offset >= text.trimEnd().length ? 'incomplete' : 'invalid', detail };
  }

  /**
   * Return the lines around the fragment at `pointer`, with
   * `contextLines` lines of leading and trailing context.
   */
  getSnippet(
    pointer: string,
    contextLines = 2,
  ): { lines: { lineNumber: number; text: string }[]; target: FragmentSourceLocation } | undefined {
    const target = this.getLocation(pointer);
    if (!target || this.sourceText === null) {
      return undefined;
    }
    const text = this.sourceText;
    const offsets = this.#offsets();
    const endLine = positionFromOffset(
      Math.min(target.offset + target.length, text.length),
      offsets,
    ).line;
    const start = Math.max(1, target.line - contextLines);
    const end = Math.min(offsets.length, endLine + contextLines);
    const lines: { lineNumber: number; text: string }[] = [];
    for (let i = start; i <= end; i++) {
      // Line `i` spans [offsets[i - 1], offsets[i] - 1) — the trailing `\n` is
      // excluded, matching a `split('\n')` of the whole text.
      const from = offsets[i - 1]!;
      const to = i < offsets.length ? offsets[i]! - 1 : text.length;
      lines.push({ lineNumber: i, text: text.slice(from, to) });
    }
    return { lines, target };
  }

  /**
   * Render `getSnippet(pointer)` as a printable block with line
   * numbers, suitable for inclusion in error messages.
   *
   * If the snippet exceeds `maxLines`, the middle is elided so the
   * output keeps a balanced head/tail and never grows unbounded.
   */
  formatSnippet(pointer: string, contextLines = 2, maxLines = 20): string | null {
    const snippet = this.getSnippet(pointer, contextLines);
    if (!snippet) {
      return null;
    }
    const width = String(snippet.lines[snippet.lines.length - 1]!.lineNumber).length;
    const formatLine = ({ lineNumber, text }: { lineNumber: number; text: string }) => {
      const prefix = String(lineNumber).padStart(width, ' ');
      const marker = lineNumber === snippet.target.line ? '>' : ' ';
      return `${marker} ${prefix} | ${text}`;
    };
    if (snippet.lines.length <= maxLines) {
      return snippet.lines.map(formatLine).join('\n');
    }
    const headCount = Math.ceil((maxLines - 1) / 2);
    const tailCount = maxLines - 1 - headCount;
    const head = snippet.lines.slice(0, headCount).map(formatLine);
    const tail = snippet.lines.slice(snippet.lines.length - tailCount).map(formatLine);
    const ellipsis = `  ${' '.repeat(width)} | ...`;
    return [...head, ellipsis, ...tail].join('\n');
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.#locations = null;
    this.sourceText = null;
    this.#lineOffsets = null;
  }

  /**
   * Hook invoked for every object node after its properties have been
   * materialized. Subclasses may mutate `obj` (e.g. to rewrite string
   * values) and/or record extra metadata. Default: no-op.
   */
  protected onObjectMaterialized(
    _obj: Record<string, unknown>,
    _node: JsoncNode,
    _pointer: string,
  ): void {}

  protected materialize(node: JsoncNode, pointer: string): unknown {
    switch (node.type) {
      case 'object': {
        const result: Record<string, unknown> = {};
        const properties = node.children ?? [];
        for (let i = 0; i < properties.length; i++) {
          const property = properties[i]!;
          const keyNode = property.children?.[0];
          const valueNode = property.children?.[1];
          if (!keyNode || valueNode === undefined) {
            continue;
          }
          const key = String(keyNode.value);
          const childPointer = `${pointer}/${escapePointerSegment(key)}`;
          result[key] = this.materialize(valueNode, childPointer);
        }
        this.onObjectMaterialized(result, node, pointer);
        return result;
      }
      case 'array': {
        const items = node.children ?? [];
        const result: unknown[] = new Array(items.length);
        for (let i = 0; i < items.length; i++) {
          const childPointer = `${pointer}/${i}`;
          result[i] = this.materialize(items[i]!, childPointer);
        }
        return result;
      }
      default:
        return node.value;
    }
  }
}

/** RFC 6901 segment escape: `~` → `~0`, `/` → `~1`. */
export function escapePointerSegment(segment: string): string {
  return segment.replace(/~/g, '~0').replace(/\//g, '~1');
}

/** Reverses {@link escapePointerSegment}: `~1` → `/`, `~0` → `~`. */
export function unescapePointerSegment(segment: string): string {
  return segment.replace(/~1/g, '/').replace(/~0/g, '~');
}

/**
 * Records the location of `node` under `pointer` and of every value below it,
 * with the pointers that {@link JSONDocument.materialize} assigns.
 */
function recordLocations(
  node: JsoncNode,
  pointer: string,
  lineOffsets: number[],
  locations: Map<string, FragmentSourceLocation>,
): void {
  const { line, column } = positionFromOffset(node.offset, lineOffsets);
  locations.set(pointer, { pointer, offset: node.offset, length: node.length, line, column });
  if (node.type === 'object') {
    for (const property of node.children ?? []) {
      const keyNode = property.children?.[0];
      const valueNode = property.children?.[1];
      if (keyNode && valueNode !== undefined) {
        const key = escapePointerSegment(String(keyNode.value));
        recordLocations(valueNode, `${pointer}/${key}`, lineOffsets, locations);
      }
    }
  } else if (node.type === 'array') {
    const items = node.children ?? [];
    for (let i = 0; i < items.length; i++) {
      recordLocations(items[i]!, `${pointer}/${i}`, lineOffsets, locations);
    }
  }
}

/**
 * Adds the entries of `map` at and below `pointer` again under `alias`, with
 * `alias` in place of the `pointer` prefix.
 */
export function copyAliasedPointers<V>(map: Map<string, V>, pointer: string, alias: string): void {
  const aliased: [string, V][] = [];
  for (const [recorded, value] of map) {
    if (recorded === pointer) {
      aliased.push([alias, value]);
    } else if (recorded.startsWith(`${pointer}/`)) {
      aliased.push([alias + recorded.slice(pointer.length), value]);
    }
  }
  for (const [key, value] of aliased) {
    map.set(key, value);
  }
}

function computeLineOffsets(text: string): number[] {
  const offsets: number[] = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      offsets.push(i + 1);
    }
  }
  return offsets;
}
function positionFromOffset(
  offset: number,
  lineOffsets: number[],
): { line: number; column: number } {
  let lo = 0;
  let hi = lineOffsets.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (lineOffsets[mid]! <= offset) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return { line: lo + 1, column: offset - lineOffsets[lo]! + 1 };
}
