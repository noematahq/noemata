import type { QueryContextFilter, QueryRenderContext } from '@noemata/sql/query_node.ts';
import type { DocumentDefinitionNode } from '../document/document_definition_node.ts';
import type { RouteDocument } from '../document/route_document.ts';
import type { RootFrame } from '../blocks/runtime/db_runtime_context.ts';
import type { ContextDocument } from '../templates/template_registry.ts';
import type { ViewInstanceNode } from '../view/model/view_instance_node.ts';
import type { DBEngine } from './db_engine.ts';
import type { FrameRuntimeRoute } from './frame_runtime_route.ts';

/**
 * Scalar identifier injected by `applyContext` when `resolution` is set.
 * Evaluates to a DateTime expression that floors timestamps to their bucket
 * start (e.g. `toDateTime64(toStartOfInterval(Timestamp, INTERVAL 1 HOUR,
 * 'UTC'), 3, 'UTC')`), so every bucket unit yields the same precision.
 */
export const TIME_BUCKET = '_time_bucket' as const;

/**
 * Scalar identifier injected by `applyContext` when `resolution` is set.
 * Evaluates to the bucket width in milliseconds (e.g. `3600000` for 1-hour
 * buckets), taken from {@link DBQueryContext.interval}.
 *
 * A month or year width converts through the fixed 30-day / 365-day
 * approximations in `TIME_UNIT_MS`, while the grid those buckets sit on is
 * calendar-aligned. Dividing by this value at that width yields a rate
 * that is off by the difference for any month other than a 30-day one.
 */
export const TIME_INTERVAL = '_time_interval' as const;

/**
 * Scalar identifier injected by `applyContext` when `timerange` is set
 * (independent of `resolution`). Evaluates to the selected window's total
 * duration in milliseconds (`end - start`, with any `transform` applied).
 *
 * The whole-window analogue of {@link TIME_INTERVAL} (one bucket's width):
 * divide a window-total `count()` by `_time_range / 1000` to get a per-second
 * rate that equals the mean of a `_time_interval`-normalised timeseries. Use
 * it for scalar RED rates (a stat card) where no bucket interval exists.
 *
 * Distinct from the block-engine `_timerange` context key (the React
 * time-range binding); this is a SQL CSE identifier, not a context binding.
 */
export const TIME_RANGE = '_time_range' as const;

/**
 * Scalar identifier injected by `applyContext` when `timerange` is set.
 * Evaluates to the time extent each output row aggregates over, in
 * milliseconds: one bucket's width ({@link TIME_INTERVAL}) when the query is
 * bucketed (a timeseries), the whole window ({@link TIME_RANGE}) otherwise.
 *
 * The context-adaptive denominator for a per-second rate: `count() /
 * (_time_grain / 1000)` yields a per-bucket rate inside a timeseries and a
 * window-mean rate in a plain scalar/range query, with the same expression.
 * Prefer it for a reusable rate (a view scalar that may be read in either
 * place); reach for {@link TIME_INTERVAL} / {@link TIME_RANGE} only when you
 * specifically need the bucket or the whole window regardless of context.
 */
export const TIME_GRAIN = '_time_grain' as const;

/**
 * Scalar identifiers injected by `applyContext`: the selected window's
 * inclusive start and exclusive end, as epoch milliseconds (with any
 * `transform` applied). The bounds of the window whose *duration* is
 * {@link TIME_RANGE}. Without a `timerange`, both are a far-future instant,
 * so a guard or bound written against them matches no row.
 *
 * Emitted as top-level `WITH` scalars, which resolve *inside* nested
 * subqueries. That is what lets a view `where` bound a scoping subquery over
 * another relation (`SessionId IN (SELECT … FROM otel_logs WHERE …)`) — the
 * per-table time predicate never enters one, so unbounded it scans the whole
 * retention window on every query of the view. Each scalar is an `int64`
 * query parameter of the same name, or a number literal in a level that
 * holds its window as literals (`LevelWindow`). ClickHouse substitutes a
 * parameter's value before analysis, so the PK prunes as for an inline
 * constant, including under arithmetic
 * (`fromUnixTimestamp64Milli(_time_start) - INTERVAL 12 HOUR`).
 */
export const TIME_START = '_time_start' as const;
export const TIME_END = '_time_end' as const;

/**
 * The deployment's `deployment.name`. Every level spec declares it as a
 * string placeholder, and the engine binds the value in each plan. Rollup
 * targets are stored in the ClickHouse database with that name.
 */
export const DEPLOYMENT_NAME = '_deployment_name' as const;

/**
 * The cluster name for calls such as
 * `clusterAllReplicas(_cluster_name, system.query_log)`, from the settings
 * file of the revision the view was compiled from, or from the connection's
 * `db.clickhouse.cluster` without one. Every level spec declares it as a
 * string placeholder, and the engine binds the value in each plan.
 */
export const CLUSTER_NAME = '_cluster_name' as const;

/**
 * Scalar identifier injected by `applyContext`.
 * Aliases the table's timestamp column to a well-known name.
 */
export const TIMESTAMP = '_ts' as const;

/**
 * A query level's context as a view compile reads it: the
 * {@link QueryRenderContext} a level's node carries, with the filters of the
 * compile when the level is filtered (`ViewCompileOptions.filters`). Bindings
 * a query adds to the view are bindings of the parameterized view its
 * statement compiles against.
 */
export interface DBQueryContext extends QueryRenderContext {
  /** The filters the level applies to the scans of the view tables they list. */
  filters?: readonly DBQueryFilter[];
  /**
   * The context of each level of the statement, by level index, which a
   * level whose render context names a level (`QueryRenderContext.level`)
   * compiles under. Only the root context of an execution carries them.
   */
  levels?: readonly DBQueryContext[];
  /**
   * The values of the statement's own parameters, by name, which the
   * compile binds beside the route's values. Only the root context of an
   * execution carries them.
   */
  values?: Readonly<Record<string, unknown>>;
}

/** One filter a query context contributes; see {@link QueryContextFilter}. */
export type DBQueryFilter = QueryContextFilter;

/**
 * The instance node that the expressions of a render or a run evaluate under:
 * the `PageInstanceNode` of a route, or the `WorkflowInstanceNode` of a
 * workflow. It names the view the queries compile against, the documents the
 * templates and query definitions come from, and the identity of the frame.
 * An implementer builds none of these per run.
 *
 * It extends {@link RootFrame}, so the instance node of a frame is the root of
 * a render or a run that shows the frame's own page.
 */
export interface FrameInstanceNode extends RootFrame {
  /** The view instance that the frame's statements compile against. */
  readonly view: ViewInstanceNode;
  /**
   * The document that supplies the frame's page and that relative references
   * resolve against: a page document, the frame document of a frame-served
   * route or of a workflow's host frame, or the standalone document.
   */
  readonly document: RouteDocument;
  /** The definition node of {@link document}, which holds its query definition nodes. */
  readonly definition: DocumentDefinitionNode;
  /**
   * The documents the frame pulls in: every `*.templates.json` reachable via
   * `@block/use` / `@expr/use`, resolved by the store. Their templates feed
   * the template registry, and their documents anchor source locations and
   * hold the query definition nodes of a node authored outside
   * {@link document}.
   */
  readonly contextDocuments: readonly ContextDocument[];
  /**
   * The route the frame serves: a page's route, or the file host of a
   * workflow's workflows file. `null` for a notebook and for a workflow
   * without a host frame.
   */
  readonly route: FrameRuntimeRoute | null;
  /**
   * Key of the frame's persisted state (`@expr/local_state`): the route
   * instance id for a page, the notebook path for a notebook, and the
   * workflow ref for a workflow.
   */
  readonly stateKey: string;
  /** The document id of the workspace page the frame shows, or `null` when it shows none. */
  readonly pageId: string | null;
  /** Whether a file in a local directory serves the frame. */
  readonly local: boolean;
}

/**
 * What a render or a run reads from its context to evaluate under a frame:
 * the engine that plans and runs the queries, and the instance node of the
 * frame. The engine has discovered the resources of the tables of
 * `frame.view` (`DBEngine.discover`) before a runtime is handed out, which
 * {@link frameRuntime} does. The resolution of a route holds one runtime, and
 * a workflow run builds one.
 */
export interface FrameRuntime<F extends FrameInstanceNode = FrameInstanceNode> {
  /** The engine that plans and runs the frame's queries. */
  readonly engine: DBEngine;
  readonly frame: F;
}

/**
 * The runtime of `frame` on `engine`: the pair, once the engine has
 * discovered the resources of the tables of the frame's view. Every host
 * builds its runtime here, so no site pairs an engine with a frame whose
 * tables the engine has not discovered.
 */
export async function frameRuntime<F extends FrameInstanceNode>(
  engine: DBEngine,
  frame: F,
): Promise<FrameRuntime<F>> {
  await engine.discover(frame.view);
  return { engine, frame };
}
