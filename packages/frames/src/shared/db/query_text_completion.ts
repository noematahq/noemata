import { quoteIdentifier } from '@noemata/sql/sql_dialect.ts';
import type {
  Range,
  SQLCompletionContext,
  Suggestion,
  SuggestionResult,
} from '@noemata/db/sql_completion/completion_types.ts';
import { SAFE_IDENTIFIER } from '@noemata/sql/placeholders.ts';
import type { QueryTextCompletion } from './db_view_metadata.ts';
import type { QueryTextKind } from './query_text_kind.ts';

/**
 * The dialect's structural completion, which {@link embedAndComplete} drives:
 * classify a cursor position in a statement, and complete that classification
 * into suggestions. What a database implementation supplies; the embedding
 * around it is shared.
 */
export interface QueryTextCompletionProvider {
  /** Purely structural, no database access; out-of-range positions clamp to `[0, sql.length]`. */
  classify(sql: string, position: number): SQLCompletionContext;
  complete(
    context: SQLCompletionContext,
    options: { signal: AbortSignal; columnMode?: 'union' | 'intersection' },
  ): Promise<SuggestionResult>;
}

/**
 * The wrap-target table for a query-text position: the nearest enclosing `from`
 * string along `path` (a block's top-level `from`, or a nested `@expr/query`'s
 * `from`). This is the scope a scalar/column/where fragment is authored against.
 * Returns `undefined` when no ancestor sets a bare-string `from` (e.g. `from` is
 * an expression or a nested frame) — column lookups then have no scope.
 */
export function nearestQueryTable(
  value: unknown,
  path: ReadonlyArray<string | number>,
): string | undefined {
  let cursor = value;
  let table: string | undefined;
  const consider = (node: unknown) => {
    if (node !== null && typeof node === 'object' && !Array.isArray(node)) {
      const from = (node as Record<string, unknown>).from;
      if (typeof from === 'string') {
        table = from;
      }
    }
  };
  consider(cursor);
  for (const segment of path) {
    if (cursor === null || typeof cursor !== 'object') {
      break;
    }
    cursor = (cursor as Record<string, unknown>)[String(segment)];
    consider(cursor);
  }
  return table;
}

interface Embedding {
  prefix: string;
  suffix: string;
}

/**
 * Complete an authored query-text fragment by embedding it into the grammatical
 * slot of a synthetic SQL statement, then running the dialect's structural
 * classifier + completion over that statement. The embedding is the only
 * per-kind step — `classify`/`complete` infer the expected node kind from the
 * fragment's position, so a scalar slot yields columns/functions, a `from` slot
 * yields tables, and a `where` slot yields columns then values, all without
 * special-casing. This is the same mechanism the search bar uses for its WHERE
 * predicates, generalised across every query-text role.
 *
 * The returned `range` is translated back into the fragment's own coordinates
 * (the synthetic prefix is stripped), so an editor surface applies an accepted
 * suggestion against the user's text, not the wrapped statement.
 */
export async function embedAndComplete(
  provider: QueryTextCompletionProvider,
  request: QueryTextCompletion,
): Promise<SuggestionResult> {
  const { kind, input, cursor, tables, contextKeys, signal, columnMode } = request;
  const { prefix, suffix } = buildEmbedding(kind, fromClause(tables));
  const sql = prefix + input + suffix;
  const position = prefix.length + cursor;
  const context = provider.classify(sql, position);
  const result = await provider.complete(context, {
    signal,
    ...(columnMode ? { columnMode } : {}),
  });
  const range = translateRange(result.range, prefix.length, cursor);
  return {
    suggestions: shapeForKind(kind, result.suggestions, contextKeys, context.prefix),
    range,
  };
}

/**
 * Restrict/augment the raw suggestions for the kind. A `column` position takes a
 * bare column name only — not the functions/aggregates a scalar expression also
 * accepts (the embedding is the same `SELECT …` slot, so the classifier offers
 * both). A `table` position folds in the in-scope context keys. Other kinds pass
 * through.
 */
function shapeForKind(
  kind: QueryTextKind,
  suggestions: ReadonlyArray<Suggestion>,
  contextKeys: readonly string[] | undefined,
  prefix: string,
): ReadonlyArray<Suggestion> {
  if (kind === 'column') {
    return suggestions.filter((suggestion) => suggestion.kind === 'column');
  }
  if (kind === 'table' && contextKeys && contextKeys.length > 0) {
    return withContextKeys(suggestions, contextKeys, prefix);
  }
  return suggestions;
}

/**
 * The synthetic statement that places `input` in the right grammatical slot.
 * `from` is the comma-separated `FROM` target list (already identifier-quoted).
 * Without one, the `FROM`/scope is dropped — the position is still classified
 * correctly, only column/value resolution is unavailable.
 */
function buildEmbedding(kind: QueryTextKind, from: string | undefined): Embedding {
  switch (kind) {
    case 'statement':
      return { prefix: '', suffix: '' };
    case 'where':
      return from
        ? { prefix: `SELECT * FROM ${from} WHERE `, suffix: '' }
        : { prefix: '', suffix: '' };
    case 'scalar':
    case 'column':
      return from
        ? { prefix: 'SELECT ', suffix: ` FROM ${from}` }
        : { prefix: 'SELECT ', suffix: '' };
    case 'table':
      return { prefix: 'SELECT * FROM ', suffix: '' };
  }
}

/**
 * The comma-separated `FROM` clause for the wrap-target tables, each rendered
 * bare when it's a legal identifier and quoted otherwise. Only a bare
 * (`VAR`-shaped) FROM target is recorded in the classifier's scope, so a bare
 * name keeps column lookups scoped to it; a quoted name still parses but falls
 * back to all view tables. Returns `undefined` for an empty/absent list so the
 * embedding drops its `FROM`.
 */
function fromClause(tables: readonly string[] | undefined): string | undefined {
  if (!tables || tables.length === 0) {
    return undefined;
  }
  return tables
    .map((table) => (SAFE_IDENTIFIER.test(table) ? table : quoteIdentifier(table)))
    .join(', ');
}

/**
 * Prepend in-scope context keys (as `table`-kind rows) that match the typed
 * prefix and aren't already suggested. They lead because they're local names
 * the author is most likely reaching for.
 */
function withContextKeys(
  suggestions: ReadonlyArray<Suggestion>,
  contextKeys: readonly string[],
  prefix: string,
): ReadonlyArray<Suggestion> {
  const existing = new Set(suggestions.map((suggestion) => suggestion.label));
  const lowerPrefix = prefix.toLowerCase();
  const extra: Suggestion[] = contextKeys
    .filter((key) => !existing.has(key) && key.toLowerCase().startsWith(lowerPrefix))
    .map((key) => ({ label: key, insertText: key, kind: 'table' }));
  return extra.length > 0 ? [...extra, ...suggestions] : suggestions;
}

/**
 * Map a suggestion range from wrapped-SQL coordinates back into the fragment's
 * own coordinates. A range that begins inside the synthetic prefix has no safe
 * translation, so it collapses to an empty span at the cursor — the suggestion
 * still surfaces, but accepting it doesn't overwrite typed characters.
 */
function translateRange(range: Range, prefixLength: number, cursor: number): Range {
  if (prefixLength === 0) {
    return range;
  }
  if (range.start < prefixLength) {
    return { start: cursor, end: cursor };
  }
  const start = range.start - prefixLength;
  const end = range.end - prefixLength;
  return { start, end: Math.max(start, end) };
}
