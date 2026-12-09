import type { SuggestionResult } from '@noemata/db/sql_completion/completion_types.ts';
import type { QueryFragment } from '@noemata/sql/query_fragment.ts';
import type { AbsoluteTimerange } from '@noemata/std/timerange/timerange_types.ts';
import type { QueryTextKind } from './query_text_kind.ts';

/**
 * A completion request for an authored query-text fragment: the text of one
 * field, the cursor inside it, and the grammatical slot it occupies.
 */
export interface QueryTextCompletion {
  kind: QueryTextKind;
  /** The fragment under the cursor — the raw field text. */
  input: string;
  /** Cursor offset into {@link input}, 0-based UTF-16. */
  cursor: number;
  /**
   * The tables columns and values resolve against. A single table scopes
   * column/value lookups to it; multiple tables (a predicate editor over a
   * multi-table view) resolve against every one, and lookups union across
   * them. Empty/omitted when the view has none — column lookups then return
   * nothing; static catalogs still apply.
   */
  tables?: readonly string[];
  /**
   * Extra `from`-target candidates for the `table` kind: in-scope context keys
   * (CTEs, context-bound results) that may or may not resolve to a queryable
   * table. Ignored for other kinds.
   */
  contextKeys?: readonly string[];
  /**
   * How column suggestions combine across {@link tables}. A predicate bar over
   * a multi-table view wants `'intersection'` — its committed filter folds into
   * every one of them, so only a column they all have is safely offerable.
   * Default: `'union'`.
   */
  columnMode?: 'union' | 'intersection';
  signal: AbortSignal;
}

/** What a {@link DBViewMetadata.values} lookup takes, either column shape. */
export interface ValueLookupOptions {
  value: string;
  tables?: string[];
  query?: QueryFragment;
  timerange?: AbsoluteTimerange;
  /**
   * How `value` matches a candidate: `'prefix'` (default) requires the value
   * to start with it; `'substring'` matches anywhere.
   */
  match?: 'prefix' | 'substring';
  /**
   * Server-side budget for this lookup. The default suits the editor, where a
   * lookup competes with a keystroke and a truncated list is a fine answer.
   * Optional because raising it is a decision only a caller with no latency
   * budget should make: a validation sweep sampling a param, where a
   * truncated read is indistinguishable from "this column has no values" and
   * would skip the route.
   */
  timeoutMs?: number;
  signal: AbortSignal;
}

/** What a {@link DBViewMetadata.values} lookup over several columns takes. */
export interface MultiValueLookupOptions extends ValueLookupOptions {
  fields: string[];
  /**
   * Maximum rows returned and the `LIMIT` of each per-table query. Defaults
   * to 100.
   */
  limit?: number;
  /**
   * Column values each returned row must match, compared as text. Only tables
   * that carry all these columns are queried.
   */
  equals?: Readonly<Record<string, string>>;
  /** Column values that returned rows must not have, compared as text. */
  excludes?: Readonly<Record<string, readonly string[]>>;
}

/**
 * What a view's tables hold, as the database reports it: the columns a query
 * may name, the values a column holds, and whether a table's projection
 * resolves at all. Completion for an authored field is one consumer of these
 * lookups and sits beside them.
 *
 * Every lookup is asynchronous and takes the caller's `signal`. An
 * implementation may share one lookup across callers (a physical table's
 * columns are the same answer for every frame over it); the signal then
 * abandons this caller's await, and the shared lookup runs on.
 */
export interface DBViewMetadata {
  /** Diagnoses cumulative samples in a bounded window; observations are warnings, not identity proofs. */
  checkSeries(
    table: string,
    options: { timerange: AbsoluteTimerange; signal: AbortSignal; checks: SeriesChecks },
  ): Promise<SeriesDiagnostic[]>;
  /**
   * Suggestions for an authored query-text fragment, with the returned range
   * in the fragment's own coordinates so an editor applies an accepted
   * suggestion against the user's text.
   */
  complete(request: QueryTextCompletion): Promise<SuggestionResult>;
  /**
   * Column names (and types) matching `field`. `tables` can be view tables,
   * physical tables, or CTEs.
   *
   * `mode` controls how multi-table results combine (ignored for `query`
   * lookups, where there is only one schema):
   * - `'union'` (default): a column is returned if it exists in ANY of the
   *   given tables (case-insensitive dedup across tables).
   * - `'intersection'`: a column is returned only if its name appears in EVERY
   *   given table. For a predicate that must hold against every view table.
   *
   * The columns and column types of a view table over a declared table come
   * from its `table` entry. The database is asked only for the types of that
   * table's row scalars.
   */
  columns(options: {
    field: string;
    tables?: string[];
    query?: QueryFragment;
    mode?: 'union' | 'intersection';
    signal: AbortSignal;
  }): Promise<{ name: string; type: string }[]>;
  /** Distinct values of one column that match `value`. */
  values(options: ValueLookupOptions & { field: string }): Promise<{ value: string }[]>;
  /** Distinct tuples across an ordered set of columns. */
  values(options: MultiValueLookupOptions): Promise<Record<string, string>[]>;
  /**
   * Column names exposed by a source plus its per-row scalar bindings. A
   * declared table's names come from its `table` entry with no lookup.
   * Other physical schemas are batched and cached per engine. Pure
   * projections are resolved locally; other relations require DESCRIBE.
   * Cancels abandoned lookups, and rejects when the schema cannot be read.
   * Scalar expression validity is checked by {@link check}.
   */
  columnNames(table: string, options: { signal: AbortSignal }): Promise<ReadonlySet<string>>;
  /**
   * Resolve a view table's whole projection against the database, rejecting
   * when it doesn't hold up — a scalar over a column the table lacks, a table
   * that isn't there. One round trip per table; for the runners (`noemata run`,
   * `validate`), never for a render. A run that checks many views
   * over the same tables passes one {@link ViewChecks} map across them, and a
   * check whose statement the map already holds is answered from it.
   */
  check(table: string, options: { signal: AbortSignal; checks?: ViewChecks }): Promise<void>;
}

/**
 * The checks a run has made, keyed by the statement each one sent (the
 * statement's text and the values it binds). The frames of one pack share
 * their views, so a run would otherwise send the same statement once per
 * route it renders; one map shared across the run answers the repeats. A
 * check that failed is dropped from the map, so the next route sends it
 * again rather than inheriting the failure.
 */
export type ViewChecks = Map<string, Promise<void>>;

/**
 * The lookups a database's structural completion draws on: the column and
 * value lookups of a {@link DBViewMetadata}, plus the table-like identifiers
 * the view offers.
 */
export type DBViewLookups = Pick<DBViewMetadata, 'columns' | 'values'> & {
  tables(): Promise<{ name: string }[]>;
};

/** A cumulative measure diagnostic, including inconclusive reads. */
export interface SeriesDiagnostic {
  measure: string;
  message: string;
}

/** One validation lifetime's diagnostic reads, keyed by executable SQL and bound parameters. */
export interface SeriesCounts {
  samples: number | string;
  conflicts: number | string;
  decreases: number | string;
  nulls: number | string;
}

export type SeriesChecks = Map<string, Promise<SeriesCounts | undefined>>;
