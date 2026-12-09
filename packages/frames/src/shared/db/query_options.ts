import type { DBQueryKind } from '@noemata/std/db_work.ts';
import type { SQLDialect } from '@noemata/sql/sql_dialect.ts';
import type { Table } from '@noemata/table/table.ts';

type QueryFormat = 'json' | 'arrow';

/** A statement's time budget in milliseconds, and what running out of it yields. */
export interface QueryTimeout {
  ms: number;
  onTimeout: 'partial' | 'reject';
}

/**
 * Options for {@link DBEngine.query}.
 *
 * Controls result format, inline data attachments, and
 * engine-specific settings.
 */
export interface QueryOptions extends QueryExecutionOptions {
  /**
   * What this query is for. Required: the engine's route to the database is
   * shared and has to schedule, and only the caller knows whether someone is
   * typing. Which kinds queue and which go straight out is policy — see
   * `DB_QUERY_KIND_CLASS`.
   */
  kind: DBQueryKind;

  /**
   * Result format.
   * - `'json'` (default): returns typed rows as objects.
   * - `'arrow'`: returns a columnar {@link Table}.
   */
  format?: QueryFormat;

  /**
   * Inline data tables to attach to the query.
   *
   * The engine handles transport in a dialect-specific way:
   * e.g. ClickHouse sends these as external tables via
   * multipart/form-data HTTP requests.
   */
  data?: Map<string, Table>;

  /**
   * Cancellation signal forwarded to the driver — required: every query
   * carries one. The engine shares identical in-flight requests and aborts
   * the underlying call only once the last subscriber abandons it, so a
   * caller that gives up (e.g. autocomplete reissuing on every keystroke, or
   * a block whose query was superseded) just drops out; the server-side work
   * is cancelled when nobody is left waiting on it.
   */
  signal: AbortSignal;

  /**
   * The `noemata.db.resources` value that the span of the statement carries:
   * the resources its compile read or skipped (`EnginePlan.resourceUses`).
   * Absent for a statement without a compile, a prepared statement, and a
   * compile that read and skipped no resource.
   */
  resources?: string;
}

/** Statement behavior shared by direct engine queries and planned view execution. */
export interface QueryExecutionOptions {
  /**
   * Engine-specific settings keyed by engine name, passed through
   * to the underlying driver.
   *
   * The shape is `{ [engine]: { …driver-options } }` — e.g. for the
   * ClickHouse engine the inner object is forwarded as
   * `clickhouse_settings` on the request
   * (`{ clickhouse: { max_execution_time: 0.1, timeout_overflow_mode: 'break' } }`),
   * layered key-by-key over the deployment's configured settings
   * (`db.clickhouse.query_settings`) and the translated `timeout` / `allColumns` options.
   */
  settings?: Partial<Record<SQLDialect, Record<string, unknown>>>;

  /**
   * A time budget for the statement. `partial` returns the rows produced when
   * the budget runs out, which is a usable degraded answer for a suggestion
   * list; `reject` fails the statement instead, for an answer that must be
   * complete to be right (a schema, a check). The driver maps it onto its own
   * settings; the default is the driver's request timeout, rejecting.
   */
  timeout?: QueryTimeout;

  /**
   * Read every queryable column of a table where the statement selects `*`,
   * including the ones a bare `SELECT *` omits (ClickHouse's MATERIALIZED and
   * ALIAS columns). A schema probe and the lookup it gates must agree on this.
   */
  allColumns?: boolean;
}
