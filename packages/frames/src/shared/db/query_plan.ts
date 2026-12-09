import type { ArenaResultSize } from '@noemata/table/arena_result_size.ts';
import type { StatementHole } from '@noemata/sql/composed_statement.ts';
import type { QueryNode, RenderedLevel } from '@noemata/sql/query_node.ts';
import type { DBQueryKind } from '@noemata/std/db_work.ts';
import type { Table } from '@noemata/table/table.ts';
import type { QueryExecutionOptions } from './query_options.ts';

/**
 * A query an engine planned against a view: the statement the database will run,
 * with the view's tables, scalars and context compiled in. What a caller
 * still has to supply is on the surface; the statement itself is not.
 */
export interface QueryPlan {
  /**
   * Where the value of each position of the statement comes from. A caller
   * resolves a `lookup` hole that {@link values} holds no value for by the
   * hole's name; reading the holes prints nothing.
   */
  readonly holes: readonly StatementHole[];
  /**
   * The value of each position when the query was planned, by position of
   * {@link holes}; a `lookup` hole that the compile's context did not hold
   * holds `undefined`. A prepared statement holds the workflow's constants,
   * and `undefined` at the positions that each occurrence fills
   * (`PreparedStatement.occurrence`). An execution with another vector of the
   * same length runs the same statement with those values
   * (`QueryExecuteOptions.values`).
   */
  readonly values: readonly unknown[];
  /**
   * The identity of the statement without its values: the structural hash
   * of its statement AST. Two plans with the same statement key run the
   * same statement and differ only in the values they bind.
   */
  readonly statementKey: string;
  /**
   * The plan's identity: {@link statementKey} with a digest of
   * {@link values}, computed on the first read. Two plans with the same key
   * differ only in the values of an execution.
   */
  readonly key: string;
  /** The digest of {@link statementKey}, written as `plan` in the statement's `log_comment`. */
  readonly id: string;
  /**
   * The readable statement `query`, the query that the caller planned, before
   * its tables and scalars are compiled in, with `values` substituted; for a
   * debug attribute. Both forms are returned so a caller can honour a capture
   * budget: `inlined` is the point, `parameterized` the fallback when
   * substituting would blow it up. With `options.levels`, `levels` lists the
   * nested levels of `parameterized` that carry their own context.
   */
  semantic(
    query: QueryNode,
    values: Readonly<Record<string, unknown>>,
    options?: { levels: boolean },
  ): { inlined: string; parameterized: string; levels?: RenderedLevel[] };
}

/** The values, tables, and kind of one execution of a {@link QueryPlan}. */
export interface QueryExecuteOptions extends QueryExecutionOptions {
  /**
   * The value of each position of the plan's statement (`QueryPlan.values`
   * with the values the caller resolved, see `planValues`); the plan's own
   * values when omitted. Only the values of `lookup` holes may differ from
   * the plan's: the values of `constant` holes belong to the statement, and
   * the plan's SQL text holds its root literal slot values, so a database
   * request would send the plan's literal for another value at such a
   * position.
   */
  values?: readonly unknown[];
  /** Inline tables, by the name the statement reads them as. */
  tables?: ReadonlyMap<string, Table>;
  /** What the query is for; `'panel'` when omitted. See `DB_QUERY_KIND_CLASS`. */
  kind?: DBQueryKind;
  /**
   * The execution registers memory it retains for later executions here, such
   * as arena blocks for input tables. The caller disposes the stack when it
   * stops executing plans over the same tables. If absent or `null`, the
   * executor keeps that memory until eviction.
   */
  lifetime?: DisposableStack | null;
  /**
   * The result size of a statement that has an owner across runs, such as an
   * `InstanceStatement`, which sizes the result block of a worker task
   * (`ArenaResultSize`). If absent or `null`, the task uses the size that the
   * arena keeps for every task without one.
   */
  resultSize?: ArenaResultSize | null;
}
