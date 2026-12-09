import type { SQLPlaceholder } from '@noemata/sql/placeholders.ts';

/**
 * The marks that the printer over fragments (`print_ast.ts`) writes into SQL
 * text and removes again, and the texts it derives from a name or a row
 * count. The module imports no code, so a reader of a mark constant loads
 * none of the printer.
 *
 * @module
 */

/**
 * Opens a level mark, which a printer writes before a nested level's text,
 * followed by the level's index and {@link LEVEL_MARK_END}. SQL text cannot
 * contain U+0000.
 */
export const LEVEL_MARK_START = '\u0000';
/** Closes a level mark's index. */
export const LEVEL_MARK_END = '\u0001';

/**
 * Opens a placeholder mark, followed by the placeholder's text. A printer
 * given a {@link PlaceholderMarking} marks each placeholder it writes.
 */
export const PLACEHOLDER_MARK_START = '\u0002';
/** Closes a placeholder mark. */
export const PLACEHOLDER_MARK_END = '\u0003';

export const NO_PLACEHOLDERS: readonly SQLPlaceholder[] = Object.freeze([]);

/** What a printer that marks placeholders counts. */
export interface PlaceholderMarking {
  /** The placeholders marked. */
  count: number;
  /** Whether text printed as written holds a brace with no placeholder found in it. */
  unscanned: boolean;
}

/** Table functions whose query argument ClickHouse reads only without parentheses. */
export const BARE_QUERY_ARGUMENTS: ReadonlySet<string> = new Set(['view', 'viewifpermitted']);
const IDENTIFIER_SHAPE = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** A printed row count ClickHouse would read as the head of a `LIMIT` range. */
const LIMIT_RANGE_HEAD = /^(?:after|until)\s*\(/i;

/** A printed row count, in parentheses when it begins with an `after(…)` or `until(…)` call. */
export function limitCountText(text: string): string {
  return LIMIT_RANGE_HEAD.test(text) ? `(${text})` : text;
}

/** A function name, a bare word or backtick-quoted, as ClickHouse quotes one. */
export function functionNameText(name: string): string {
  return IDENTIFIER_SHAPE.test(name) ? name : `\`${name.replace(/`/g, '\\`')}\``;
}
