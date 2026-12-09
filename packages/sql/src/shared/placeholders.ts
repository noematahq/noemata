import type { QueryParser } from './query_parser.ts';

/**
 * One parameter placeholder occurrence in SQL text (`{name:Type}` in
 * ClickHouse), with offsets and the placeholder's declared type as authored
 * (case preserved). {@link QueryParser.scanPlaceholders} finds them.
 */
export interface SQLPlaceholder {
  /** Parameter name as it appears in the placeholder. */
  readonly name: string;
  /** Declared type in the dialect's spelling, e.g. `Identifier`, `String`, `Array(String)`. */
  readonly type: string;
  /** Offset of the placeholder's first character. */
  readonly start: number;
  /** Offset after the placeholder's last character. */
  readonly end: number;
}

/**
 * The placeholder of `sql` when `placeholders`, the placeholders of `sql`,
 * are one placeholder with only whitespace around it, and `undefined`
 * otherwise.
 */
export function solePlaceholder(
  sql: string,
  placeholders: readonly SQLPlaceholder[],
): SQLPlaceholder | undefined {
  const [placeholder] = placeholders;
  return placeholders.length === 1 &&
    sql.slice(0, placeholder!.start).trim() === '' &&
    sql.slice(placeholder!.end).trim() === ''
    ? placeholder
    : undefined;
}

/** Matches dot-qualified identifiers allowed for inline use in SQL text. */
export const SAFE_IDENTIFIER = /^[A-Za-z_][\w]*(\.[A-Za-z_][\w]*)*$/;

export interface Edit {
  start: number;
  end: number;
  value: string;
}

/** Apply non-overlapping `[start, end)` replacements to `sql`. */
export function applyEdits(sql: string, edits: readonly Edit[]): string {
  if (edits.length === 0) {
    return sql;
  }
  const sorted = [...edits].sort((a, b) => a.start - b.start);
  let out = '';
  let at = 0;
  for (const edit of sorted) {
    out += sql.slice(at, edit.start) + edit.value;
    at = edit.end;
  }
  return out + sql.slice(at);
}

/**
 * Renders `value` as a SQL literal of the placeholder's declared `type`, or
 * `null` when it can't be faithfully represented — in which case the
 * placeholder is left as-is. Dialect-specific, so the dialect supplies it.
 */
export type SQLLiteralFormatter = (value: unknown, type: string) => string | null;

/** A SQL string paired with the placeholders and offsets scanned from it. */
export interface ScannedSQL {
  readonly sql: string;
  readonly placeholders: readonly SQLPlaceholder[];
}

/** Scans `sql` for placeholders using `parser`. */
export function scanSQL(parser: QueryParser, sql: string): ScannedSQL {
  return { sql, placeholders: parser.scanPlaceholders(sql) };
}

/** A substitution's SQL, with the names of the placeholders it replaced and of those it left. */
export interface SubstitutedSQL {
  readonly sql: string;
  /** The names of the placeholders replaced by a literal at one or more occurrences. */
  readonly substituted: ReadonlySet<string>;
  /** The names of the placeholders left as written at one or more occurrences. */
  readonly kept: ReadonlySet<string>;
}

/** Substitutes formattable values and returns the parameter names used. */
export function substituteParameters(
  { sql, placeholders }: ScannedSQL,
  parameters: Record<string, unknown> | undefined,
  formatLiteral: SQLLiteralFormatter,
): SubstitutedSQL {
  const substituted = new Set<string>();
  const kept = new Set<string>();
  if (!parameters || Object.keys(parameters).length === 0) {
    for (const placeholder of placeholders) {
      kept.add(placeholder.name);
    }
    return { sql, substituted, kept };
  }
  const edits: Edit[] = [];
  for (const placeholder of placeholders) {
    const literal = Object.hasOwn(parameters, placeholder.name)
      ? formatLiteral(parameters[placeholder.name], placeholder.type)
      : null;
    if (literal === null) {
      kept.add(placeholder.name);
      continue;
    }
    edits.push({ start: placeholder.start, end: placeholder.end, value: literal });
    substituted.add(placeholder.name);
  }
  return { sql: applyEdits(sql, edits), substituted, kept };
}
