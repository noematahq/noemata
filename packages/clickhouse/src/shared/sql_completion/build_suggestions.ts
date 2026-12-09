import uniqBy from 'lodash-es/uniqBy.js';
import { abortError } from '@noemata/std/abort.ts';
import type {
  CompletionKind,
  CompletionScope,
  Range,
  SQLSection,
  SQLCompletionContext,
  Suggestion,
  SuggestionResult,
} from '@noemata/db/sql_completion/completion_types.ts';
import type { DBViewLookups } from '@noemata/frames/shared/db/db_view_metadata.ts';
import { CLICKHOUSE_FUNCTIONS } from '../db/clickhouse_functions/index.ts';
import { formatValueLiteral, isComplexValueType } from './value_format.ts';

const DEFAULT_KEYWORDS: ReadonlyArray<string> = ['NOT', 'TRUE', 'FALSE', 'NULL'];

const DEFAULT_POST_LHS_OPERATORS: ReadonlyArray<string> = [
  '=',
  '!=',
  '<',
  '<=',
  '>',
  '>=',
  'IN',
  'NOT IN',
  'LIKE',
  'NOT LIKE',
  'ILIKE',
  'BETWEEN',
  'IS NULL',
  'IS NOT NULL',
];

const DEFAULT_POST_RHS_OPERATORS: ReadonlyArray<string> = ['AND', 'OR'];

const DEFAULT_LIMIT = 50;
const DEFAULT_FUNCTION_LIMIT = 30;

/**
 * A catalog source: either a fixed array (compile-time stable, like
 * ClickHouse keywords) or a function that fetches the entries on
 * first use — typically backed by `system.completions`.
 *
 * Async sources are invoked at most once per `completeSuggestions`
 * invocation per kind, and rejections fall through to an empty list
 * so a transient failure doesn't break completion.
 */
type CatalogSource =
  ReadonlyArray<string> | ((signal: AbortSignal) => Promise<ReadonlyArray<string>>);

export interface SuggestionCatalogs {
  keywords?: ReadonlyArray<string>;
  postLhsOperators?: ReadonlyArray<string>;
  postRhsOperators?: ReadonlyArray<string>;
  /** Defaults to the synced ClickHouse function catalog (non-aggregate, non-alias). */
  functions?: ReadonlyArray<string>;
  /** Defaults to the synced ClickHouse function catalog (aggregate, non-alias). */
  aggregates?: ReadonlyArray<string>;
  /**
   * ClickHouse settings (after `SETTINGS`). No static default — the
   * orchestrator returns `[]` when omitted. Plug a
   * `system.completions`-backed source in via {@link CatalogSource}
   * to populate.
   */
  settings?: CatalogSource;
  /** Storage engines (after `ENGINE =`). No static default. */
  engines?: CatalogSource;
  /** Data type names (after `CAST(x AS …)`, column-type slots). */
  dataTypes?: CatalogSource;
  /** Output formats (after `FORMAT`). */
  formats?: CatalogSource;
  /** Database names (before a `.` qualifier, or after `USE`). */
  databases?: CatalogSource;
}

export interface CompleteSuggestionsOptions {
  signal: AbortSignal;
  catalogs?: SuggestionCatalogs;
  /** Global cap across all kinds. Default: 50. */
  limit?: number;
  /** Per-kind cap for function/aggregate lists. Default: 30. */
  functionLimit?: number;
  /**
   * How column suggestions combine across the in-scope tables. `'intersection'`
   * offers only columns every one of them has — what a predicate bar needs,
   * since its committed filter folds into all of them. Default: `'union'`.
   */
  columnMode?: 'union' | 'intersection';
}

/**
 * Resolve a {@link SQLCompletionContext} into rendered suggestions.
 *
 * Fans out per kind in {@see SQLCompletionContext.suggest}, merges
 * the results, prefix-filters, de-duplicates by `(kind, label)`, and
 * applies the global cap.
 *
 * Behavior per kind:
 *
 * - `keyword` / `post_lhs_operator` / `post_rhs_operator` →
 *   prefix-filter against the matching static catalog. Operators get
 *   a trailing space (the next slot always wants whitespace before
 *   the next token).
 * - `function` / `aggregate` → static catalog inserted as `name()`
 *   with caret between parens.
 * - `column` → `db.columns({ field: prefix, tables, signal })`,
 *   scoped to physical tables visible at the cursor. Trails with a
 *   space in WHERE/HAVING where the next token is unambiguously an
 *   operator; bare elsewhere.
 * - `value` → `db.values({ field: scope.comparisonField, value:
 *   prefix, tables, signal })` with the column's type resolved in
 *   parallel via `db.columns`. Numeric / Bool columns insert bare
 *   literals; string-like columns insert single-quoted literals with
 *   doubled-quote / backslash escaping; Array / Tuple / Map columns
 *   are suppressed (no valid scalar literal form). At paren depth 0
 *   trails with a space so the classifier's next call surfaces
 *   `post_rhs_operator`; inside `IN (…)` lists, bare.
 * - `table` → `db.tables()`, case-insensitive prefix filter.
 * - `cte` → `scope.ctes` from the classifier's enclosing WITH list.
 * - `subquery_alias` → `scope.tables` filtered to subquery-alias
 *   entries (with their alias as the visible name).
 * - `table_function` → empty (no classifier source, no static catalog).
 * - `data_type` / `engine` / `format` / `database` / `setting` → empty.
 */
export async function completeSuggestions(
  context: SQLCompletionContext,
  db: DBViewLookups,
  opts: CompleteSuggestionsOptions,
): Promise<SuggestionResult> {
  const { signal } = opts;
  const limit = opts.limit ?? DEFAULT_LIMIT;
  const functionLimit = opts.functionLimit ?? DEFAULT_FUNCTION_LIMIT;

  const catalog: ResolvedCatalogs = {
    keywords: opts.catalogs?.keywords ?? DEFAULT_KEYWORDS,
    postLhsOperators: opts.catalogs?.postLhsOperators ?? DEFAULT_POST_LHS_OPERATORS,
    postRhsOperators: opts.catalogs?.postRhsOperators ?? DEFAULT_POST_RHS_OPERATORS,
    functions:
      opts.catalogs?.functions ??
      CLICKHOUSE_FUNCTIONS.filter((f) => !f.is_aggregate && !f.alias_to).map((f) => f.name),
    aggregates:
      opts.catalogs?.aggregates ??
      CLICKHOUSE_FUNCTIONS.filter((f) => f.is_aggregate && !f.alias_to).map((f) => f.name),
    settings: opts.catalogs?.settings,
    engines: opts.catalogs?.engines,
    dataTypes: opts.catalogs?.dataTypes,
    formats: opts.catalogs?.formats,
    databases: opts.catalogs?.databases,
  };

  if (signal.aborted) {
    throw abortError();
  }

  const { prefix, scope } = context;
  const { section, parenDepth } = context.debug;

  // Independent per-kind fan-out — DB-shaped kinds (`column`,
  // `value`, `table*`) each hit `db.*` separately; running them
  // serially blocks the static kinds behind any network call.
  const groups = await Promise.all(
    context.suggest.map((kind) =>
      fetchForKind(
        kind,
        prefix,
        scope,
        section,
        parenDepth,
        signal,
        db,
        catalog,
        functionLimit,
        opts.columnMode,
      ),
    ),
  );

  const merged = uniqBy(groups.flat(), keyOf);
  return {
    suggestions: merged.length > limit ? merged.slice(0, limit) : merged,
    range: context.range,
  };
}

interface ResolvedCatalogs {
  keywords: ReadonlyArray<string>;
  postLhsOperators: ReadonlyArray<string>;
  postRhsOperators: ReadonlyArray<string>;
  functions: ReadonlyArray<string>;
  aggregates: ReadonlyArray<string>;
  settings: CatalogSource | undefined;
  engines: CatalogSource | undefined;
  dataTypes: CatalogSource | undefined;
  formats: CatalogSource | undefined;
  databases: CatalogSource | undefined;
}

/**
 * Resolve a {@link CatalogSource} to its entry list. Async sources
 * have their rejection swallowed — a missing `system.completions`
 * table or a transient lookup failure must not break the rest of
 * the suggestion fan-out.
 */
async function resolveCatalogSource(
  source: CatalogSource | undefined,
  signal: AbortSignal,
): Promise<ReadonlyArray<string>> {
  if (!source) {
    return [];
  }
  if (typeof source === 'function') {
    try {
      return await source(signal);
    } catch {
      return [];
    }
  }
  return source;
}

async function fetchForKind(
  kind: CompletionKind,
  prefix: string,
  scope: CompletionScope,
  section: SQLSection,
  parenDepth: number,
  signal: AbortSignal,
  db: DBViewLookups,
  catalog: ResolvedCatalogs,
  functionLimit: number,
  columnMode: 'union' | 'intersection' | undefined,
): Promise<Suggestion[]> {
  switch (kind) {
    case 'keyword': {
      return filterStatic(catalog.keywords, prefix).map((label) => ({
        label,
        insertText: label,
        kind,
      }));
    }
    case 'function':
    case 'aggregate': {
      const pool = kind === 'function' ? catalog.functions : catalog.aggregates;
      const detail = kind === 'function' ? 'fn' : 'agg';
      return filterStaticCapped(pool, prefix, functionLimit).map((label) => ({
        label,
        insertText: `${label}()`,
        cursorOffset: label.length + 1,
        kind,
        detail,
      }));
    }
    case 'column': {
      const cols = await db.columns({
        field: prefix,
        tables: scopeTableNames(scope),
        ...(columnMode ? { mode: columnMode } : {}),
        signal,
      });
      const trailing = COLUMN_SPACE_SECTIONS.has(section) ? ' ' : '';
      return cols.map((c) => ({
        label: c.name,
        insertText: `${c.name}${trailing}`,
        kind,
        detail: c.type,
      }));
    }
    case 'table': {
      const tables = await db.tables();
      const lower = prefix.toLowerCase();
      return tables
        .filter((t) => t.name.toLowerCase().startsWith(lower))
        .map((t) => ({ label: t.name, insertText: t.name, kind }));
    }
    case 'cte': {
      // CTE names live in the classifier's per-query scope, not in
      // the view's physical tables — `db.tables()` would not see them.
      const lower = prefix.toLowerCase();
      return scope.ctes
        .filter((name) => name.toLowerCase().startsWith(lower))
        .map((name) => ({ label: name, insertText: name, kind }));
    }
    case 'subquery_alias': {
      // Subquery aliases are bound at parse time and visible via
      // `scope.tables` with `kind: 'subquery_alias'`.
      const lower = prefix.toLowerCase();
      return scope.tables
        .filter((t) => t.kind === 'subquery_alias')
        .map((t) => t.alias ?? t.name)
        .filter((name) => name.toLowerCase().startsWith(lower))
        .map((name) => ({ label: name, insertText: name, kind }));
    }
    case 'table_function': {
      // The classifier doesn't track table-function calls and we don't
      // ship a static catalog yet. Return empty rather than
      // mis-suggesting physical view tables under the wrong kind.
      return [];
    }
    case 'value': {
      const field = scope.comparisonField;
      if (!field) {
        return [];
      }
      // When the cursor sits inside a string literal the classifier
      // returns a quoted prefix (e.g. `'fo`) so the editor's prefix-
      // vs-label match against quoted labels (`'foo'`) lines up. The
      // DB filter is against raw value content, so strip the leading
      // quote here.
      const valueFilter = prefix.startsWith("'") ? prefix.slice(1) : prefix;
      // Resolve the column's type in parallel with the value fetch
      // so we can quote correctly and skip Array/Tuple/Map columns
      // whose printed `toString` form isn't a valid scalar literal.
      const tables = scopeTableNames(scope);
      const [columnsForType, rows] = await Promise.all([
        db.columns({ field, tables, signal }),
        db.values({ field, value: valueFilter, tables, signal }),
      ]);
      const fieldType = columnsForType.find(
        (c) => c.name.toLowerCase() === field.toLowerCase(),
      )?.type;
      if (fieldType && isComplexValueType(fieldType)) {
        return [];
      }
      // At paren depth 0 the next token after a value is a logical
      // connective; trail with a space so the classifier's next call
      // surfaces `post_rhs_operator`. Inside `IN (…)` the next token
      // is `,`/`)`, so leave bare.
      const trailing = parenDepth === 0 ? ' ' : '';
      return rows.map((r) => {
        const literal = formatValueLiteral(r.value, fieldType);
        return {
          label: literal,
          insertText: `${literal}${trailing}`,
          kind,
        };
      });
    }
    case 'post_lhs_operator':
    case 'post_rhs_operator': {
      const pool =
        kind === 'post_lhs_operator' ? catalog.postLhsOperators : catalog.postRhsOperators;
      return filterStatic(pool, prefix).map((label) => ({
        label,
        insertText: `${label} `,
        kind,
      }));
    }
    case 'data_type': {
      const labels = await resolveCatalogSource(catalog.dataTypes, signal);
      return filterStatic(labels, prefix).map((label) => ({
        label,
        insertText: label,
        kind,
      }));
    }
    case 'engine': {
      const labels = await resolveCatalogSource(catalog.engines, signal);
      return filterStatic(labels, prefix).map((label) => ({
        label,
        insertText: label,
        kind,
      }));
    }
    case 'format': {
      const labels = await resolveCatalogSource(catalog.formats, signal);
      return filterStatic(labels, prefix).map((label) => ({
        label,
        insertText: label,
        kind,
      }));
    }
    case 'database': {
      const labels = await resolveCatalogSource(catalog.databases, signal);
      return filterStatic(labels, prefix).map((label) => ({
        label,
        insertText: label,
        kind,
      }));
    }
    case 'setting': {
      const labels = await resolveCatalogSource(catalog.settings, signal);
      return filterStatic(labels, prefix).map((label) => ({
        label,
        insertText: label,
        kind,
      }));
    }
  }
}

/** Stable composite key for de-duplicating suggestions by identity. */
export function keyOf(s: Pick<Suggestion, 'kind' | 'label'>): string {
  return `${s.kind}:${s.label}`;
}

/**
 * Sections where the next syntactically valid token after a completed
 * column name is unambiguously an operator — so it's safe to append
 * a trailing space. Anywhere else (SELECT lists, GROUP BY, etc.) the
 * next slot might be a comma, AS, or end-of-clause.
 */
const COLUMN_SPACE_SECTIONS: ReadonlySet<SQLSection> = new Set<SQLSection>(['where', 'having']);

/**
 * Physical table names in scope at the cursor, narrowed to the kinds
 * `db.columns`/`db.values` understand. Subquery aliases / CTEs / table
 * functions are in-query identifiers — passing them to the DB layer
 * would produce `UNKNOWN_TABLE`.
 */
function scopeTableNames(scope: CompletionScope): string[] | undefined {
  const names = scope.tables.filter((t) => t.kind === 'table').map((t) => t.name);
  return names.length > 0 ? names : undefined;
}

function filterStatic(pool: ReadonlyArray<string>, prefix: string): string[] {
  if (!prefix) {
    return pool.slice();
  }
  const lower = prefix.toLowerCase();
  return pool.filter((s) => s.toLowerCase().startsWith(lower));
}

/**
 * Prefix-filter with an in-loop cap. For pools the size of the
 * ClickHouse function catalog (~1700), filtering then slicing scans
 * the whole list per keystroke; this short-circuits once the cap is
 * met.
 */
function filterStaticCapped(pool: ReadonlyArray<string>, prefix: string, cap: number): string[] {
  const out: string[] = [];
  const lower = prefix.toLowerCase();
  for (const s of pool) {
    if (prefix === '' || s.toLowerCase().startsWith(lower)) {
      out.push(s);
      if (out.length >= cap) {
        break;
      }
    }
  }
  return out;
}

/**
 * Helper for callers that drive the editor with a SQL _fragment_
 * (e.g. a WHERE-clause body without the leading `WHERE`). Synthesize
 * the surrounding statement at classify-time and translate the
 * returned range back into the fragment's coordinate space.
 */
export interface WrapOptions {
  prefix: string;
  suffix?: string;
}

export interface WrapResult {
  sql: string;
  position: number;
  offset: number;
}

export function applyWrap(input: string, cursor: number, wrap: WrapOptions): WrapResult {
  const offset = wrap.prefix.length;
  return {
    sql: wrap.prefix + input + (wrap.suffix ?? ''),
    position: offset + cursor,
    offset,
  };
}

export function translateRange(range: Range, offset: number): Range {
  if (offset === 0) {
    return range;
  }
  return {
    start: Math.max(0, range.start - offset),
    end: Math.max(0, range.end - offset),
  };
}
