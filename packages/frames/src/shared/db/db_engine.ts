import type { Observable } from 'rxjs';
import type { DBQueryKind } from '@noemata/std/db_work.ts';
import type { InMemoryLiteral } from '@noemata/sql/plan/query_plan.ts';
import type { SharedInMemoryPlan } from '@noemata/sql/plan/shared_in_memory_plan.ts';
import type { QueryFragment, RenderedFragment } from '@noemata/sql/query_fragment.ts';
import type { QueryNode, QueryRenderOptions, RenderedQuery } from '@noemata/sql/query_node.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import type { SQLDialect } from '@noemata/sql/sql_dialect.ts';
import type { Table } from '@noemata/table/table.ts';
import type { ViewDialect } from '../view/measure/view_dialect.ts';
import type { ViewInstanceNode } from '../view/model/view_instance_node.ts';
import type { ResolvedQueryOptions } from './db_driver.ts';
import type { DBViewMetadata } from './db_view_metadata.ts';
import type { CompileReads } from './compile_reads.ts';
import type { CompiledStatement } from './compile_statement.ts';
import type { DBQueryContext } from './frame_runtime.ts';
import type { StatementInput } from './instance_statement.ts';
import type { ViewCompileOptions } from './view_compile_options.ts';
import type { ViewCompiledQuery, ViewCompiler } from './view_compiler.ts';
import type { PlanTarget } from './compiled_plan.ts';
import type { PreparedStatement } from './prepared_statement.ts';
import type { QueryExecuteOptions, QueryPlan } from './query_plan.ts';
import type { QueryExecutionOptions, QueryOptions } from './query_options.ts';

/**
 * Singleton, connection-level database interface.
 *
 * Owns dialect-specific SQL services: the dialect that parses and prints,
 * planning queries against view instances, and their execution. One engine
 * per database connection. The in-memory fast path runs inside
 * {@link execute}, so `query` only sees statements bound for the database.
 *
 * A {@link FrameRuntime} pairs an engine with the instance node of the frame
 * a render or a run evaluates under.
 */
export interface DBEngine {
  readonly dialect: SQLDialect;
  /** The dialect this engine speaks: it parses authored SQL into the IR and prints the IR back. */
  readonly queryDialect: QueryDialect;
  /** Resolve statement behavior through the driver for both execution paths. */
  resolveQueryOptions(options: QueryExecutionOptions): ResolvedQueryOptions;
  /** See {@link DBDriver.measurementSettings}; `withMeasurementSettings` applies them to every statement. */
  readonly measurementSettings: Readonly<Record<string, string | number | boolean>>;
  /**
   * Render a {@link QueryNode} tree into this engine's dialect SQL
   * (text + parameters). Parameter nodes, identifiers, and
   * context-consuming macros (`time_bucket`, `timerange`, …) are lowered
   * to the dialect by the engine — there is no dialect parameter. A caller
   * that renders a tree of a frame store passes the store's interning table
   * (`QueryRenderOptions.interning`, as `CompiledQuery.interning` carries
   * it), and the engine passes the options to the dialect unchanged.
   */
  render(node: QueryNode, options?: QueryRenderOptions): RenderedQuery;

  /**
   * Execute a query against the database, returning typed rows (JSON transport).
   *
   * When `options.format` is `'arrow'`, returns a columnar
   * {@link Table} instead. When `options.data` is provided,
   * the engine attaches inline data tables using the appropriate
   * dialect mechanism (e.g. ClickHouse external tables). A rendered
   * statement's recorded placeholders spare its binding a scan of the text.
   */
  query(
    query: QueryFragment | RenderedFragment,
    options: QueryOptions & { format: 'arrow' },
  ): Promise<Table>;
  query<TRow>(query: QueryFragment | RenderedFragment, options: QueryOptions): Promise<TRow[]>;

  /**
   * Reads the discovered resources of the physical tables the view of
   * `instance` reads, once per table per deployment revision, and resolves
   * to `instance` once they are read. Statements compile against the
   * instance after that.
   */
  discover(instance: ViewInstanceNode): Promise<ViewInstanceNode>;

  /**
   * The compiler of this engine's driver over the resources the engine
   * discovered. It serves the compiles that are not statements, such as a
   * lookup's query or the rollups a table reaches.
   */
  readonly compiler: ViewCompiler;

  /**
   * Compiles the query of `statement` against `instance` under the root
   * level's context `context` (`ViewCompiler.compileStatement`). The compile
   * of an instance statement is read from and kept on the statement. The
   * discovered resources of the instance's tables are read first
   * ({@link discover}).
   */
  compileStatement(
    instance: ViewInstanceNode,
    statement: StatementInput,
    context?: DBQueryContext,
    options?: ViewCompileOptions,
  ): CompiledStatement;

  /**
   * Moves to deployment `revision` and rediscovers known tables in the
   * background. Plans read the new results once every read settles.
   */
  setRevision(revision: string): void;

  /** The dialect a frame store resolves the views this engine compiles for (`DBDriver.viewDialect`). */
  readonly viewDialect: ViewDialect;

  /**
   * The plan of a compiled statement ({@link compileStatement}): the
   * identity of its statement AST, which the engine composes against the
   * interning table of the compile (`CompiledQuery.interning`), with the
   * route's values, the window values, and the filter values the compile
   * read bound as parameters, and the resources it read. The plan prints
   * its SQL text when a reader first asks for it.
   *
   * `target` names the owner of the composed statement (`PlanTarget`): a
   * lifetime whose executions read it, or none (`closed`), after which each
   * execution composes it again. The engine reports the plan demand record
   * of the plan when it first plans the plan in an hour.
   */
  plan(compiled: CompiledStatement, target: PlanTarget): QueryPlan;

  /**
   * The time the engine reports plan demand records by, in epoch
   * milliseconds (`PlanDemandReporter.time`), or `NO_REPORT_TIME` for an
   * engine that reports none. A prepared statement whose shape is due at this
   * time does not serve an occurrence (`InstanceStatement.plan`).
   */
  planDemandTime(): number;

  /**
   * The prepared statement of `compiled`, the compile of an instance
   * statement against `instance` that read `reads`, whose interning table
   * keeps the statement AST in its kept region (`PreparedStatement.prepare`).
   * `own` holds the names of the statement's own parameters whose values the
   * compile bound. The prepared statement keeps nothing of `compiled`. The
   * engine reports the plan demand record of the statement's shape when the
   * shape is due (`PlanDemandReporter.prepared`).
   */
  prepare(
    compiled: ViewCompiledQuery,
    reads: CompileReads,
    instance: ViewInstanceNode,
    own: ReadonlySet<string>,
  ): PreparedStatement;

  /**
   * Runs a plan this engine made: subscribing runs it, unsubscribing cancels
   * it. A plan whose inline tables answer it is served in memory and emits on
   * subscribe; the rest goes to the database with the tables uploaded beside
   * it.
   */
  execute(plan: QueryPlan, options?: QueryExecuteOptions): Observable<Table>;

  /**
   * Runs a prepared in-memory plan, such as gap filling or change detection.
   * Subscription starts execution; unsubscription cancels it.
   * `tables` maps each planned table name to its input, and
   * `parameters` supplies the plan's runtime constants by index. `kind`
   * defaults to `'panel'`. `lifetime` is `QueryExecuteOptions.lifetime`.
   */
  executeInMemory(
    plan: SharedInMemoryPlan,
    tables: ReadonlyMap<string, Table>,
    options: {
      parameters: readonly InMemoryLiteral[];
      kind?: DBQueryKind;
      lifetime?: DisposableStack | null;
    },
  ): Observable<Table>;

  /**
   * Completion, column, value, and validation lookups for the view of
   * `instance`. Lookups run through this engine. The engine keeps the lookups
   * of an instance with the facts its compiler keeps on the instance
   * (`ViewCompiler.metadata`), so every reader of one instance gets one object.
   */
  metadata(instance: ViewInstanceNode): DBViewMetadata;
}

/**
 * A {@link DBEngine} as its creator holds it. An engine that plans its
 * in-memory work on a calling-thread engine of its own disposes that engine
 * here, which removes the engine's subscriptions to the kept regions that
 * its statements named (`CallingThreadInMemoryEngine`). An engine over the
 * runtime of a pool disposes nothing, because that runtime ends with its
 * pool. The creator disposes the engine when no statement runs on it any
 * more; a view of the engine (`withQueryKind`) is not disposed.
 */
export interface OwnedDBEngine extends DBEngine, Disposable {}
