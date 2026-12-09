import { distinctUntilChanged, NEVER, of, type Observable } from 'rxjs';
import type { ArenaResultSize } from '@noemata/table/arena_result_size.ts';
import { resolveComparisonShift } from '@noemata/std/timerange/timerange_comparison.ts';
import {
  captureJSON,
  captureStatement,
  CAPTURED_SQL_MAX_LENGTH,
  PARAMETERS_MAX_LENGTH,
  type SemanticStatementCapture,
} from '@noemata/telemetry';
import { formatResolution, formatTimeInterval } from '@noemata/std/resolution.ts';
import { intervalToMs } from '@noemata/std/timerange/timerange_utils.ts';
import { referencedTables } from '@noemata/sql/table_references.ts';
import type { QueryContextFilter, QueryNode } from '@noemata/sql/query_node.ts';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import { DISPLAY_TIMEZONE } from '@noemata/std/timerange/timerange_types.ts';
import { stringify } from '@noemata/std/stringify.ts';
import type { TimeContext } from '@noemata/table/time_context.ts';
import { Table } from '@noemata/table/table.ts';
import type { QueryRenderer } from '@noemata/sql/query_renderer.ts';
import type { QueryPlan } from '../../../../db/query_plan.ts';
import { holeValuesByName } from '../../../../db/plan_values.ts';
import type { DBQueryContext, DBQueryFilter, FrameRuntime } from '../../../../db/frame_runtime.ts';
import { TIMESTAMP, TIME_BUCKET } from '../../../../db/frame_runtime.ts';
import { resultColumnSources } from '../../../../db/result_column_sources.ts';
import { statementLevelContext } from '../../../../db/statement_level_context.ts';
import { timePointerColumns } from '../../../../time/time_context.ts';
import { timeContextFrom } from '../../../../time/time_context_from.ts';
import { optionalContextValue$ } from '../../../runtime/context/optional_context_value.ts';
import type { ReadableContext } from '../../../runtime/context/readable_context.ts';
import { ScopeOverlay } from '../../../runtime/context/scope_overlay.ts';
import { FrameRuntimeContext, RootFrameContext } from '../../../runtime/db_runtime_context.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { ExpressionSlotList } from '../../../runtime/expressions/expression_slot_list.ts';
import {
  constantSource,
  deferSource,
  type SourceInput,
  type SourceStream,
} from '../../../runtime/expressions/expression_source.ts';
import { Stages } from '../../../runtime/expressions/stages.ts';
import { SwitchedOutput } from '../../../runtime/expressions/switched_output.ts';
import { FilterContext, type Filter } from '../../../runtime/filter_context.ts';
import { RenderSessionContext } from '../../../runtime/render_session.ts';
import { statementIdentity } from '../../../runtime/statement_identity.ts';
import { holdOutputs } from '../../../util/hold_outputs.ts';
import { filteredLevelContext } from '../../../../db/filtered_level_context.ts';
import {
  NO_COMPILE_OPTIONS,
  type ViewCompileOptions,
} from '../../../../db/view_compile_options.ts';
import { CLOSED_PLAN } from '../../../../db/compiled_plan.ts';
import { applyColumnPresentation } from './apply_column_presentation.ts';
import {
  queryContextStreams,
  queryFilters$,
  type QueryContextStreams,
} from './query_context_streams.ts';
import {
  resolveQueryBindings,
  type LiftedTableBinding,
  type ResolvedQuery,
} from './resolve_query_bindings.ts';
import { FromRelationNameError } from './query_errors.ts';
import { textsOf } from './relation_positions.ts';
import { fromRelation, type FromRelation } from './resolve_query_expressions.ts';
import type { StructuredQueryNode, StructuredQueryWalk } from './structured_query_node.ts';
import { consumerNodeContext, executionTracking$, trackExecution } from './track_execution.ts';

/** A query resolved against its context and planned, before it executes. */
export interface PlannedQuery extends ResolvedQuery {
  queryContext: DBQueryContext;
  sourceSql?: string;
  semanticSql: () => SemanticStatementCapture | undefined;
  /** The identity of the planned statement without its values (`QueryPlan.statementKey`). */
  planKey: string;
  /** The digest of `planKey` (`QueryPlan.id`). */
  planId: string;
  /** The result columns that rename a column, with the renamed column's name. */
  columnSources: ReadonlyMap<string, string>;
  /**
   * The result size of the instance statement that the query runs
   * (`InstanceStatement.resultSize`); `null` for a query built for one run.
   */
  resultSize: ArenaResultSize | null;
}

/** Query result and context captured for that result. */
interface ExecutedQuery {
  table: Table;
  queryContext: DBQueryContext;
  /**
   * The tables the query read as inline `data:`, the resolved sources a
   * pass-through query inherits its time context from (see {@link applyTimeContext}).
   */
  externalTables: ReadonlyMap<string, Table>;
  /**
   * The runtime the query executed against, whose view declares the formats and
   * labels of the result's columns (see {@link applyColumnPresentation}). A
   * runtime swap re-executes through the same subscription, so the result
   * carries the runtime that produced it.
   */
  frameRuntime: FrameRuntime;
  /** The result columns that rename a column, with the renamed column's name. */
  columnSources: ReadonlyMap<string, string>;
}

/** A query node with relation results inserted into its `from` slots. */
interface SubstitutedQuery {
  query: StructuredQueryNode;
  /** The expression context with the query's external-table bindings. */
  overlay: ReadableContext;
}

/** A query node and its reconstructed query. */
interface QueryRun extends SubstitutedQuery {
  reconstructed: unknown;
}

/** A `from` binding and its expression's result stream. */
interface FromBinding {
  id: string;
  output$: Observable<unknown>;
}

/**
 * Replaces relation-valued `from` results in the query. Removes the matching
 * bindings from the external-table context and adds table data from returned
 * queries under the identifiers those queries read. Returns `unsubstituted`
 * when no result is a relation.
 *
 * @throws InvalidTableReferenceError when a binding result is neither table data nor a supported relation.
 * @throws FromRelationExpressionError when a relation holds an `@expr/*` expression.
 * @throws InvalidFromQueryError when a returned query does not match its schema.
 * @throws FromRelationNameError when a relation names the table of another `from` binding.
 */
function queryWithFromRelations(
  unsubstituted: SubstitutedQuery,
  context: ReadableContext,
  tables: Map<string, Observable<unknown>>,
  bindings: readonly FromBinding[],
  results: readonly unknown[],
): SubstitutedQuery {
  const relations = new Map<string, FromRelation>();
  bindings.forEach(({ id }, index) => {
    const relation = fromRelation(id, results[index]);
    if (relation !== undefined) {
      relations.set(id, relation);
    }
  });
  if (relations.size === 0) {
    return unsubstituted;
  }
  // The substituted query chooses binding ids absent from its text. A
  // relation that mentions a remaining id would change which table it reads.
  // The remaining ids are those of `from` and CTE bindings and of table data.
  const remaining = [
    ...[...tables.keys()].filter((id) => !relations.has(id)),
    ...unsubstituted.query.walk.tableValues.map(([id]) => id),
  ];
  for (const relation of relations.values()) {
    const texts = textsOf(relation);
    const conflict = remaining.find((id) => texts.some((text) => text.includes(id)));
    if (conflict !== undefined) {
      throw new FromRelationNameError(conflict);
    }
  }
  const query = unsubstituted.query.withFromRelations(relations);
  // The substituted slot no longer reads its binding. Remove that binding
  // so it cannot shadow a database table named by the relation. Bind table
  // data inside the returned query under the identifier the query reads.
  const external = new Map([...tables].filter(([id]) => !relations.has(id)));
  return { query, overlay: tableOverlay(context, withTableValues(external, query.walk)) };
}

/** Adds the table data in `walk` under the identifiers the query reads. */
function withTableValues(
  tables: Map<string, Observable<unknown>>,
  walk: StructuredQueryWalk<unknown>,
): Map<string, Observable<unknown>> {
  if (walk.tableValues.length === 0) {
    return tables;
  }
  const bound = new Map(tables);
  for (const [id, table] of walk.tableValues) {
    bound.set(id, of(table));
  }
  return bound;
}

/** Overlays `context` with the external tables in `tables`. */
function tableOverlay(
  context: ReadableContext,
  tables: Map<string, Observable<unknown>>,
): ReadableContext {
  return tables.size === 0 ? context : new ScopeOverlay(context, tables);
}

/**
 * Whether two `from:` result combinations contain the same relation values,
 * treating any two `Table` values as equivalent. A single source produces a
 * value; multiple sources produce an array.
 */
function isSameFromResults(previous: unknown, next: unknown): boolean {
  if (!Array.isArray(previous) || !Array.isArray(next)) {
    return isSameFromResult(previous, next);
  }
  return previous.every((value, index) => isSameFromResult(value, next[index]));
}

/** Whether two `from` results are identical or both contain table data. */
function isSameFromResult(previous: unknown, next: unknown): boolean {
  return previous === next || (previous instanceof Table && next instanceof Table);
}

/**
 * Runs one {@link StructuredQueryNode} at a time against the context of its
 * environment: binds the embedded table and value expressions, resolves and
 * plans the statement on every window, filter, and value emission, executes
 * it under execution tracking, and stamps the result with time and column
 * presentation metadata.
 *
 * - {@link set} with a new node keeps the slot of every table binding and
 *   value expression whose expression is unchanged, and keeps it subscribed
 *   across the switch.
 * - A window, filter, value, or runtime emission re-plans and re-executes
 *   through the existing subscription.
 * - `output$` and `resolved$` keep their identity for the life of the pipeline.
 * - Both outputs are `ExpressionSource`s whose `evaluate()` resolves, plans,
 *   and executes the current query once, without the streams.
 */
export class QueryPipeline {
  /** The executed query's result. */
  readonly output$: SwitchedOutput<Table>;
  /** The planned query, without executing it. */
  readonly resolved$: SwitchedOutput<PlannedQuery>;
  private readonly env: ExpressionEnvironment;
  /** The stages of every query the pipeline ran; disposed with the pipeline. */
  private readonly stages: Stages;
  private readonly tables: ExpressionSlotList<unknown>;
  private readonly values: ExpressionSlotList<unknown>;
  private readonly streams: QueryContextStreams;
  private readonly runtime$: Observable<FrameRuntime>;
  private query: StructuredQueryNode | null = null;
  private walk: StructuredQueryWalk<unknown> | null = null;
  /** The source position for each lifted table binding. */
  private bindingKinds: ReadonlyMap<string, LiftedTableBinding> = new Map();
  /** The query to lower, with relation results inserted, and its reconstruction. */
  private run$: Observable<QueryRun> = NEVER;
  private filters$: Observable<Filter[]>;
  private hasFilters: boolean;
  private hasRenderSession = false;
  private hasRootFrame = false;
  /** The planned query whose source subscription is live, or `null` when none is. */
  private connected: Observable<PlannedQuery> | null = null;
  /** The execution stage that is subscribed, or `null` when none is. */
  private executing: Observable<ExecutedQuery> | null = null;
  private retired = false;

  constructor(env: ExpressionEnvironment) {
    this.env = env;
    this.output$ = new SwitchedOutput<Table>(env.owner);
    this.resolved$ = new SwitchedOutput<PlannedQuery>(env.owner);
    this.stages = new Stages(env);
    this.tables = new ExpressionSlotList(env);
    this.values = new ExpressionSlotList(env);
    this.streams = queryContextStreams(env.context);
    this.runtime$ = deferSource(() => env.context.value$(FrameRuntimeContext), { distinct: true });
    this.hasFilters = env.context.has(FilterContext);
    this.filters$ = queryFilters$(env.context, this.stages);
  }

  /**
   * Runs `query` with the table bindings and value expressions of `walk`:
   * `query.walk` by default, or the walk of one run of a node query, which
   * binds that run's tables. Probes which ambient keys the
   * context declares on every call, and rebuilds the pipeline when `query`,
   * `walk`, or a probe changed.
   *
   * @throws ExpressionError when a table or value expression throws while
   * receiving its input, and the error of a walk or reconstruction that fails.
   */
  set<R>(query: StructuredQueryNode<R>, walk: StructuredQueryWalk<R> = query.walk): void {
    const context = this.env.context;
    const hasFilters = context.has(FilterContext);
    const hasRenderSession = context.has(RenderSessionContext);
    const hasRootFrame = context.has(RootFrameContext);
    if (
      query === this.query &&
      walk === this.walk &&
      hasFilters === this.hasFilters &&
      hasRenderSession === this.hasRenderSession &&
      hasRootFrame === this.hasRootFrame
    ) {
      return;
    }
    // The walk lifts the query's embedded sub-expressions out: non-query
    // `from:` / `with.<name>.cte` expressions become table bindings, and
    // value-position expressions are resolved before lowering. An authored
    // node keeps its walk, so every run of a document fragment shares it.
    // While subscribed, the current resolution is detached before the slots
    // change, so it never plans a new value with the previous query, and the
    // slots stay subscribed until the new resolution subscribes them, so an
    // unchanged expression is not torn down and executed again.
    const held =
      this.connected === null
        ? null
        : holdOutputs([...this.tables.outputs$, ...this.values.outputs$]);
    try {
      if (held !== null) {
        this.resolved$.next(NEVER);
        this.output$.next(NEVER);
      }
      // The run carries the query, so a new query binds again with its walk.
      if (walk !== this.walk || query !== this.query) {
        this.bindWalk(query, walk);
      }
      if (hasFilters !== this.hasFilters) {
        this.filters$ = queryFilters$(context, this.stages);
      }
      this.query = query;
      this.hasFilters = hasFilters;
      this.hasRenderSession = hasRenderSession;
      this.hasRootFrame = hasRootFrame;
      this.rebuild();
    } finally {
      held?.unsubscribe();
    }
  }

  /** The stream of the current query's results that {@link output$} follows, or `null` before {@link set}. */
  get current$(): Observable<Table> | null {
    return this.output$.current$;
  }

  /** The stream of the current query's plans that {@link resolved$} follows, or `null` before {@link set}. */
  get currentResolved$(): Observable<PlannedQuery> | null {
    return this.resolved$.current$;
  }

  /**
   * Disposes the pipeline once nothing subscribes to the streams of its
   * current query, for a host that hands those streams out and replaces the
   * pipeline with another.
   */
  retire(): void {
    this.retired = true;
    this.disposeIfIdle();
  }

  /** Disposes the expressions of the current query and completes both outputs. */
  dispose(): void {
    this.tables.dispose();
    this.values.dispose();
    this.stages.dispose();
    this.output$.complete();
    this.resolved$.complete();
  }

  /** Checks a retired pipeline for subscribers after the current unsubscribe completes. */
  private scheduleRetirement(): void {
    if (this.retired) {
      queueMicrotask(this.disposeIfIdle);
    }
  }

  private readonly disposeIfIdle = (): void => {
    if (this.connected === null && this.executing === null) {
      this.dispose();
    }
  };

  /**
   * Resolves `query`'s table bindings and value expressions. Reuses a slot
   * when its expression has not changed.
   */
  private bindWalk(query: StructuredQueryNode, walk: StructuredQueryWalk<unknown>): void {
    const { tableBindings, valueExpressions, fromBindingIds, cteBindings } = walk;
    // Table results resolve through the overlay as external tables. Relation
    // results from `from` expressions replace their slots below.
    this.tables.set(tableBindings.map(([, expression]) => expression));
    // Value expressions resolve before lowering, so the reconstruction can
    // inline their present values. They stay in walk order, which is the
    // order `reconstruct` reads them in.
    this.values.set(valueExpressions.map(({ expression }) => expression));
    const outputs = this.tables.outputs$;
    const tables = new Map(tableBindings.map(([id], index) => [id, outputs[index]!]));
    const context = this.env.context;
    const unsubstituted: SubstitutedQuery = {
      query,
      overlay: tableOverlay(context, withTableValues(tables, walk)),
    };
    // A failed table binding is described by the `from:` slot or CTE it binds.
    // Only these overlay keys are synthetic; the remaining keys come from
    // authored context.
    this.bindingKinds = new Map(
      tableBindings.map(([id]): [string, LiftedTableBinding] => {
        const cte = cteBindings.get(id);
        return [id, cte === undefined ? { from: true } : { cte }];
      }),
    );
    const values = this.values.outputs$;
    const fromBindings = tableBindings.flatMap(([id], index) =>
      fromBindingIds.has(id) ? [{ id, output$: outputs[index]! }] : [],
    );
    // Relation results replace their `from` slots in a query node that keeps
    // its own lowerings. Table results keep the slot binding for later tables.
    const query$: SourceInput<SubstitutedQuery> =
      fromBindings.length === 0
        ? constantSource(unsubstituted)
        : this.stages.map(
            fromBindings.map(({ output$ }) => output$),
            (...results) =>
              queryWithFromRelations(unsubstituted, context, tables, fromBindings, results),
            { share: 'replay', guard: distinctUntilChanged(isSameFromResults) },
          );
    // A query without value or `from` expressions is constant and needs no share.
    this.run$ =
      values.length === 0 && fromBindings.length === 0
        ? constantSource({ ...unsubstituted, reconstructed: walk.reconstruct([]) })
        : this.stages.map(
            [query$, ...values],
            (substituted: SubstitutedQuery, ...resolved: unknown[]): QueryRun => ({
              ...substituted,
              // A query with relations substituted reconstructs through its
              // own walk; otherwise `walk` may be the walk of one run.
              reconstructed: (substituted === unsubstituted
                ? walk
                : substituted.query.walk
              ).reconstruct(resolved),
            }),
            { share: 'replay' },
          );
    this.walk = walk;
  }

  /** Builds the resolution and execution of the current run and switches both outputs to them. */
  private rebuild(): void {
    const planned$ = this.plan();
    const executed$ = this.execute(planned$);
    const stamped$ = stampResults(executed$, this.stages);
    this.resolved$.next(planned$);
    this.output$.next(stamped$);
    if (this.executing === executed$) {
      // A consumer that subscribes the output again in the same task, as a
      // context entry that republishes its source does, finds the new
      // execution running instead of starting it a second time.
      const keep = holdOutputs([stamped$]);
      queueMicrotask(() => keep.unsubscribe());
    }
  }

  /**
   * Resolves the current run's query to SQL, parameters, external tables, and
   * query context on every emission of the window, filters, run, and runtime.
   */
  private plan(): SourceStream<PlannedQuery> {
    const { timerange$, timerangeEvaluation$, roundTimerange$ } = this.streams;
    const bindingKinds = this.bindingKinds;
    const stages = this.stages;
    const planned$: SourceStream<PlannedQuery> = stages.switchMap(
      [timerange$, timerangeEvaluation$, roundTimerange$, this.filters$, this.run$, this.runtime$],
      (timerange, evaluation, roundTimerange, filters, run, frameRuntime) => {
        const { engine } = frameRuntime;
        const instance = frameRuntime.frame.view;
        // The options of a plan that reads no inline table, built once for the plans of this lowering.
        const compileOptions: ViewCompileOptions =
          filters.length === 0 ? NO_COMPILE_OPTIONS : { filters };
        const ambient = {
          timerange,
          filtered: filters.length > 0,
          timezone: DISPLAY_TIMEZONE,
          // The scope's instant, so every query under one window resolves a
          // relative bound the same way.
          now: evaluation.now,
          roundTimerange,
        };
        // Each plan of the lowering, such as a plan for new inline tables,
        // compiles the same lowered node.
        const { node, instanceStatement, context, ...lowered } = run.query.lower(
          run.reconstructed,
          ambient,
          frameRuntime.engine.queryDialect,
        );
        // The authored SQL before the view CTEs, scalars, and window and
        // filter predicates are compiled in: the source the debug panel
        // shows. It is statement text, so the capture policy applies.
        const sourceSql =
          lowered.authored === undefined
            ? undefined
            : captureStatement(lowered.authored, lowered.authored);
        const { queryDialect } = frameRuntime.engine;
        const resolved$ = resolveQueryBindings({
          tables:
            instanceStatement?.readTables(queryDialect.context) ??
            referencedTables(node, queryDialect.context),
          placeholders:
            instanceStatement?.freePlaceholders(queryDialect) ??
            node.freePlaceholders(queryDialect),
          plan: (relations) => {
            const options: ViewCompileOptions =
              relations.size === 0 ? compileOptions : { filters, relations };
            // An instance statement plans an occurrence with its prepared form.
            if (instanceStatement !== null) {
              return instanceStatement.plan(engine, instance, context, options);
            }
            const plan = engine.plan(
              engine.compileStatement(instance, node, context, options),
              CLOSED_PLAN,
            );
            return { plan, values: plan.values, positions: null };
          },
          context: run.overlay,
          frameRuntime,
          bindingKinds,
          stages,
        });
        return stages.map([resolved$], (resolvedQuery): PlannedQuery => ({
          ...resolvedQuery,
          ...(lowered.settings && { settings: lowered.settings }),
          ...(lowered.timeout && { timeout: lowered.timeout }),
          ...(lowered.allColumns !== undefined && { allColumns: lowered.allColumns }),
          queryContext: filteredLevelContext(context, filters),
          ...(sourceSql !== undefined && { sourceSql }),
          // Built after the bindings: a context-bound placeholder's value
          // exists only once `resolveQueryBindings` has resolved it.
          semanticSql: createSemanticSqlProducer(
            resolvedQuery.plan,
            instanceStatement?.query ?? node,
            resolvedQuery.values,
            context,
            filters,
            frameRuntime.engine.queryDialect,
          ),
          planKey: resolvedQuery.plan.statementKey,
          planId: resolvedQuery.plan.id,
          columnSources: instanceStatement?.columnSources ?? resultColumnSources(node),
          resultSize: instanceStatement?.resultSize ?? null,
        }));
      },
      {
        share: 'replay',
        onSubscribe: () => {
          this.connected = planned$;
          return () => {
            if (this.connected === planned$) {
              this.connected = null;
            }
            this.scheduleRetirement();
          };
        },
      },
    );
    return planned$;
  }

  /** Executes each plan of `planned$` for the active frame runtime and tracks its in-flight work. */
  private execute(planned$: SourceStream<PlannedQuery>): SourceStream<ExecutedQuery> {
    const context = this.env.context;
    const env = this.env;
    const stages = this.stages;
    const runtime$ = deferSource(() => context.value$(FrameRuntimeContext));
    const tracking$ = executionTracking$(context, stages);
    // The engine's render session, seeded at the engine root. Engines that
    // do not seed it still run.
    const renderSession$ = optionalContextValue$(RenderSessionContext, context);
    // The root frame (the render's route and page), seeded first-wins, so it
    // is the same at every depth. `_frameRuntime` shadows to the nearest frame.
    const rootFrame$ = optionalContextValue$(RootFrameContext, context);
    const executed$: SourceStream<ExecutedQuery> = deferSource(() => {
      // Attribute every execution to the consuming node, captured once per
      // subscription or evaluation and applied around each execution: a
      // window or filter change re-executes outside any cycle, where the
      // active node context is arbitrary. Falls back to the node hosting the
      // expression.
      const consumer = consumerNodeContext(env.telemetry);
      return stages.switchMap(
        [runtime$, tracking$, planned$, renderSession$, rootFrame$],
        (frameRuntime, tracking, planned, renderSession, rootFrame) => {
          // Read the render session at execution time (`begin` opens a new
          // one if the engine is idle), so a re-query is grouped with the
          // settle burst it triggers.
          const session = renderSession?.begin();
          return trackExecution(env.executions, executeResolvedQuery(frameRuntime, planned), {
            tracking,
            // The render's route and page, the frame the query ran under,
            // and the render session, read at execution time because they
            // resolve asynchronously relative to the subscription.
            node: {
              ...consumer,
              identity: statementIdentity(rootFrame, frameRuntime.frame.route),
              ...(session && {
                renderSessionId: session.sessionId,
                renderIndex: session.index,
              }),
              ...(planned.sourceSql !== undefined && { sourceSql: planned.sourceSql }),
              ...(planned.semanticSql && { semanticSql: planned.semanticSql }),
              planKey: planned.planKey,
              planId: planned.planId,
              dbContext: summarizeQueryContext(
                planned.queryContext,
                frameRuntime.engine.queryDialect,
              ),
            },
            project: (table): ExecutedQuery => ({
              table,
              queryContext: planned.queryContext,
              externalTables: planned.externalTables,
              frameRuntime,
              columnSources: planned.columnSources,
            }),
          });
        },
        {
          onSubscribe: () => {
            this.executing = executed$;
            return () => {
              if (this.executing === executed$) {
                this.executing = null;
              }
              this.scheduleRetirement();
            };
          },
        },
      );
    });
    return executed$;
  }
}

/** Adds time and column presentation metadata to each executed result, as a shared stage of `stages`. */
function stampResults(executed$: SourceStream<ExecutedQuery>, stages: Stages): SourceStream<Table> {
  // `withTimeContext` allocates a new `Table`. Identity-keyed consumers
  // downstream, such as `externalTableToken` keying the query cache on the
  // instance, would see an unchanged result as new, so the stamp is reused
  // for the same source table, runtime, and time fields.
  let memo:
    | {
        table: Table;
        key: string;
        frameRuntime: FrameRuntime;
        columnSources: ReadonlyMap<string, string>;
        out: Table;
      }
    | undefined;
  return stages.map(
    [executed$],
    ({ table, queryContext, externalTables, frameRuntime, columnSources }) => {
      const { timerange, transform, resolution, timezone } = queryContext;
      const memoKey = stringify([timerange, transform, resolution, timezone]);
      if (
        memo !== undefined &&
        memo.table === table &&
        memo.key === memoKey &&
        memo.frameRuntime === frameRuntime &&
        memo.columnSources === columnSources
      ) {
        return memo.out;
      }
      const out = applyColumnPresentation(
        applyTimeContext(table, queryContext, externalTables),
        frameRuntime,
        columnSources,
      );
      memo = { table, key: memoKey, frameRuntime, columnSources, out };
      return out;
    },
    { share: 'replay' },
  );
}

/**
 * Builds the semantic statement of `query`, the query that `plan` planned,
 * for a recorded span, subject to the statement-capture policy. Resolves nested-level context references against
 * the execution's root context before capturing each level.
 */
function createSemanticSqlProducer(
  plan: QueryPlan,
  query: QueryNode,
  values: readonly unknown[],
  root: DBQueryContext,
  filters: readonly DBQueryFilter[],
  renderer: QueryRenderer,
): () => SemanticStatementCapture | undefined {
  let cache: { value: SemanticStatementCapture | undefined } | undefined;
  return () => {
    if (cache === undefined) {
      try {
        const resolvedParameters = holeValuesByName(plan.holes, values);
        const { inlined, parameterized, levels } = plan.semantic(query, resolvedParameters, {
          levels: true,
        });
        const sql = captureStatement(inlined, parameterized);
        const capturedLevels =
          levels === undefined
            ? undefined
            : captureJSON(
                levels.map(({ offset, kind, context }) => ({
                  offset,
                  kind,
                  ...levelContextFields(
                    filteredLevelContext(statementLevelContext(context, root), filters),
                    renderer,
                  ),
                })),
                CAPTURED_SQL_MAX_LENGTH,
              );
        cache = {
          value:
            sql === undefined
              ? undefined
              : {
                  sql,
                  parameterized,
                  parameters: captureJSON(resolvedParameters, PARAMETERS_MAX_LENGTH),
                  ...(capturedLevels !== undefined && { levels: capturedLevels }),
                },
        };
      } catch {
        cache = { value: undefined };
      }
    }
    return cache.value;
  };
}

/** Query-context filters as `{ sql, parameters?, tables? }`, rendering each predicate with `renderer`. */
function filterFields(filters: readonly QueryContextFilter[], renderer: QueryRenderer) {
  return filters.map(({ expression, tables }) => {
    const { sql, parameters } =
      typeof expression === 'string' || 'sql' in expression
        ? toFragmentObject(expression)
        : renderer.render(expression);
    return {
      sql,
      ...(parameters !== undefined && Object.keys(parameters).length > 0 && { parameters }),
      ...(tables !== undefined && { tables }),
    };
  });
}

/** Serializes non-empty query-context filters, rendering each predicate with `renderer`. */
function serializeFilters(context: DBQueryContext, renderer: QueryRenderer): string | undefined {
  if (context.filters === undefined || context.filters.length === 0) {
    return undefined;
  }
  return captureJSON(filterFields(context.filters, renderer), CAPTURED_SQL_MAX_LENGTH);
}

/**
 * A nested level's own context in the fields of the query-context
 * attributes.
 */
function levelContextFields(context: DBQueryContext, renderer: QueryRenderer) {
  return {
    ...(context.timerange && {
      timerange_start: context.timerange.start,
      timerange_end: context.timerange.end,
    }),
    ...(context.selectedEnd !== undefined && { selected_end: context.selectedEnd }),
    ...(context.resolution !== undefined && { resolution: formatResolution(context.resolution) }),
    ...(context.timezone !== undefined && { timezone: context.timezone }),
    ...(context.transform && {
      transform: resolveComparisonShift(context.timerange, context.transform),
    }),
    ...(context.interval !== undefined && { interval: formatTimeInterval(context.interval) }),
    ...(context.filters &&
      context.filters.length > 0 && { filters: filterFields(context.filters, renderer) }),
  };
}

/** Returns serializable query-context fields for telemetry, or `undefined` when none are set. */
function summarizeQueryContext(context: DBQueryContext, renderer: QueryRenderer) {
  const filters = serializeFilters(context, renderer);
  const summary = {
    ...(context.timerange && {
      timerangeStart: context.timerange.start,
      timerangeEnd: context.timerange.end,
    }),
    ...(context.selectedEnd !== undefined && { selectedEnd: context.selectedEnd }),
    ...(context.resolution !== undefined && { resolution: formatResolution(context.resolution) }),
    ...(context.timezone !== undefined && { timezone: context.timezone }),
    ...(context.transform && {
      transform: stringify(resolveComparisonShift(context.timerange, context.transform)),
    }),
    ...(context.interval !== undefined && {
      interval: formatTimeInterval(context.interval),
      bucketSeconds: Math.floor(intervalToMs(context.interval) / 1000),
    }),
    ...(context.filters && context.filters.length > 0 && { filterCount: context.filters.length }),
    ...(filters !== undefined && { filters }),
  };
  return Object.keys(summary).length > 0 ? summary : undefined;
}

/** Returns the input time context for an untransformed query with one context-bearing input. */
function inheritedTimeContext(
  table: Table,
  queryContext: DBQueryContext,
  externalTables: ReadonlyMap<string, Table>,
): TimeContext | undefined {
  if (queryContext.resolution !== undefined || queryContext.transform !== undefined) {
    return undefined;
  }
  let inherited: TimeContext | undefined;
  for (const input of externalTables.values()) {
    const time = input.meta.time;
    if (time === undefined) {
      continue;
    }
    if (inherited !== undefined) {
      return undefined;
    }
    inherited = time;
  }
  if (inherited === undefined) {
    return undefined;
  }
  const names = new Set(table.names);
  const survives = timePointerColumns(inherited).every((column) => names.has(column));
  if (!survives) {
    return undefined;
  }
  // The displayed window is the outer query's when it has one: the same rows
  // may be shaped under a window the input never saw. Everything else — the
  // grid, the shift, and the range the rows cover — belongs to the input.
  return {
    ...inherited,
    ...(queryContext.timerange !== undefined && { window: { ...queryContext.timerange } }),
  };
}

/** Adds the query's time window, bucket grid, and time-column names to result metadata. */
function applyTimeContext(
  table: Table,
  queryContext: DBQueryContext,
  externalTables: ReadonlyMap<string, Table>,
): Table {
  const inherited = inheritedTimeContext(table, queryContext, externalTables);
  const time =
    inherited ??
    timeContextFrom(queryContext, {
      ...(table.names.includes(TIME_BUCKET) && { bucketColumn: TIME_BUCKET }),
      ...(table.names.includes(TIMESTAMP) && { timestampColumn: TIMESTAMP }),
    });

  if (time === undefined) {
    return table.meta.time === undefined ? table : table.withTimeContext(undefined);
  }
  // Only for a grid this query built: a pass-through query's `order_by` is the
  // author's, and its rows are already in the order they asked for.
  const ordered =
    inherited === undefined &&
    time.buckets !== undefined &&
    !inBucketOrder(table, time.buckets.column)
      ? table.orderby([time.buckets.column])
      : table;
  return ordered.withTimeContext(time);
}

/**
 * Whether the rows of `table` are sorted by `column` ascending with nulls
 * last, as the statement's `ORDER BY` declared ({@link Table.ordering}), or
 * there is at most one row. A key without a null placement sorts by the
 * dialect's default, which matters only when the column holds a null.
 */
function inBucketOrder(table: Table, column: string): boolean {
  if (table.numRows <= 1) {
    return true;
  }
  const first = table.ordering[0];
  if (first === undefined || first.column !== column || first.direction !== 'asc') {
    return false;
  }
  return first.nulls === 'last' || table.toArrow().getChild(column)!.nullCount === 0;
}

/** Executes a resolved query and cancels it when a newer query replaces it. */
function executeResolvedQuery(
  frameRuntime: FrameRuntime,
  resolved: PlannedQuery,
): Observable<Table> {
  return frameRuntime.engine.execute(resolved.plan, {
    values: resolved.values,
    tables: resolved.externalTables,
    settings: resolved.settings,
    timeout: resolved.timeout,
    allColumns: resolved.allColumns,
    resultSize: resolved.resultSize,
  });
}
