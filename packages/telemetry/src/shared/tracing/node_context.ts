import { type Context, context, createContextKey } from '@opentelemetry/api';
import type { Span, SpanProcessor } from '@opentelemetry/sdk-trace-base';
import { Observable } from 'rxjs';
import {
  ATTR_NOEMATA_DB_BUCKET_SECONDS,
  ATTR_NOEMATA_DB_FILTER_COUNT,
  ATTR_NOEMATA_DB_FILTERS,
  ATTR_NOEMATA_DB_INTERVAL,
  ATTR_NOEMATA_DB_SELECTED_END,
  ATTR_NOEMATA_DB_SEMANTIC_LEVELS,
  ATTR_NOEMATA_DB_SEMANTIC_PARAMETERS,
  ATTR_NOEMATA_DB_SEMANTIC_STATEMENT,
  ATTR_NOEMATA_DB_RESOLUTION,
  ATTR_NOEMATA_DB_PLAN_KEY,
  ATTR_NOEMATA_DB_SEMANTIC_SQL,
  ATTR_NOEMATA_DB_SOURCE_SQL,
  ATTR_NOEMATA_DB_TIMERANGE_END,
  ATTR_NOEMATA_DB_TIMERANGE_START,
  ATTR_NOEMATA_DB_TIMEZONE,
  ATTR_NOEMATA_DB_TRANSFORM,
  ATTR_NOEMATA_DB_WINDOW_SECONDS,
  ATTR_NOEMATA_NODE_ID,
  ATTR_NOEMATA_NODE_PATH,
  ATTR_NOEMATA_NODE_TYPE,
  ATTR_NOEMATA_RENDER_INDEX,
  ATTR_NOEMATA_RENDER_SESSION_ID,
  ATTR_NOEMATA_RUN_ID,
  ATTR_NOEMATA_COMPONENT,
  ATTR_NOEMATA_WORKFLOW_REF,
} from '../semconv.ts';
import { STATEMENT_IDENTITY_FIELDS, type StatementIdentity } from './statement_identity.ts';
import { activeRunTelemetryContext } from './run_context.ts';
import { componentOf, workflowRefOf } from './component_context.ts';

/**
 * Ambient description of the engine node whose work is currently
 * executing. `nodeId` is the POSITIONAL node id: a block's declared-id alias
 * is registered only after its first reducer cycle (the reducer itself
 * declares it), so the position is all that is known when the cycle opens.
 * `nodePath` resolves that position to the readable path (`Engine
 * .readableNodeId`) and is a LAZY producer for the same reason: read when a
 * span is recorded rather than when the context is created, by which time the
 * alias is usually registered. Positions change with every page edit, so
 * stored telemetry groups on the path. A node under no declared id resolves to
 * its own position, which is then written as the path.
 *
 * `identity` is the route, page, and query frame of the work (see
 * {@link StatementIdentity}): the rendered route groups a whole tree's spans,
 * and the query frame names the embedded `@block/frame` the work ran under.
 *
 * `renderSessionId` / `renderIndex` identify the render (session + 0-based
 * render within it) the work ran in — read live at execution time so a
 * re-query carries the render it actually triggered, not the one it was
 * authored in.
 *
 * `sourceSql` is the query as authored (pre view-compilation), when the work is
 * a SQL-authored query execution — stamped so the debug panel can show the
 * uncompiled source alongside the compiled statement the DB span carries.
 * `semanticSql` is the query rendered against the frame's view before the view
 * is compiled in (both authored kinds), with its bound values substituted in so
 * the statement stands on its own. It is a LAZY producer, not a string:
 * rendering it is non-trivial and it feeds a debug-only attribute, so it runs
 * only here (in {@link NodeContextSpanProcessor.onStart}) when a span is
 * actually recorded, and returns `undefined` if it can't render. `dbContext` is
 * the serializable subset of the run-time `DBQueryContext`
 * (timerange/resolution/timezone/…).
 */
export interface NodeTelemetryContext {
  nodeId: string;
  nodePath: () => string;
  /**
   * The node's registered type (e.g. `@block/table`). `null` for a query's
   * fallback context, which names only the compiling scope's position.
   */
  nodeType: string | null;
  identity?: StatementIdentity;
  renderSessionId?: string;
  renderIndex?: number;
  sourceSql?: string;
  semanticSql?: () => SemanticStatementCapture | undefined;
  /** The identity of the planned statement without its values (`QueryPlan.statementKey`). */
  planKey?: string;
  /** The digest of `planKey` (`QueryPlan.id`), written as `plan` in `log_comment`. */
  planId?: string;
  dbContext?: NodeQueryContext;
}

/**
 * The serializable subset of a query's `DBQueryContext`, carried on the node
 * context so {@link NodeContextSpanProcessor} can stamp it as `noemata.db.*`
 * attributes. Non-serializable parts of `DBQueryContext` (filter expression
 * nodes, the bindings `Map`) are reduced to `filterCount` / omitted.
 */
interface NodeQueryContext {
  timerangeStart?: number;
  timerangeEnd?: number;
  selectedEnd?: number;
  resolution?: string;
  timezone?: string;
  transform?: string;
  interval?: string;
  /** Bucket width in whole seconds, written as `bucket_seconds` in `log_comment`. */
  bucketSeconds?: number;
  filterCount?: number;
  /** Serialized filters for `ATTR_NOEMATA_DB_FILTERS`, omitted when capture is disabled or exceeds its size limit. */
  filters?: string;
}

/**
 * Returns the length of `query`'s time range in whole seconds, or
 * `undefined` when either endpoint is absent.
 */
export function queryWindowSeconds(query: NodeQueryContext): number | undefined {
  const { timerangeStart, timerangeEnd } = query;
  return timerangeStart !== undefined && timerangeEnd !== undefined
    ? Math.floor((timerangeEnd - timerangeStart) / 1000)
    : undefined;
}

/** Semantic statement text and bound values permitted by the capture policy. */
export interface SemanticStatementCapture {
  /** Statement with values substituted, or parameterized text when substituted text exceeds the capture limit. */
  sql: string;
  /** The statement with its placeholders in place. */
  parameterized: string;
  /** JSON of values bound to placeholders; omitted when empty or over the capture limit. */
  parameters?: string;
  /** JSON of nested levels with their own context; omitted when none exist or the value exceeds the capture limit. */
  levels?: string;
}

const NODE_TELEMETRY_CONTEXT_KEY = createContextKey('noemata.node');

/**
 * Run `fn` with `node` as the ambient node context. Every span started
 * (sync or, under a zone-aware context manager, async) within it is
 * stamped with the node's id by {@link NodeContextSpanProcessor}.
 */
export function withNodeTelemetryContext<T>(node: NodeTelemetryContext, fn: () => T): T {
  return context.with(context.active().setValue(NODE_TELEMETRY_CONTEXT_KEY, node), fn);
}

/** The ambient node context on `ctx`, or `undefined` outside node work. */
export function getNodeTelemetryContext(ctx: Context): NodeTelemetryContext | undefined {
  return ctx.getValue(NODE_TELEMETRY_CONTEXT_KEY) as NodeTelemetryContext | undefined;
}

/** The currently ambient node context, or `undefined` outside node work. */
export function activeNodeTelemetryContext(): NodeTelemetryContext | undefined {
  return getNodeTelemetryContext(context.active());
}

/**
 * Wrap `source` so each subscription's subscribe runs under `node`'s
 * telemetry context. Used inside a `switchMap` projection, this stamps
 * every EXECUTION of a re-created inner observable with the same node —
 * regardless of which ambient context happened to trigger the emission.
 */
export function inNodeTelemetryContext<T>(
  node: NodeTelemetryContext,
  source: Observable<T>,
): Observable<T> {
  return new Observable<T>((subscriber) =>
    withNodeTelemetryContext(node, () => source.subscribe(subscriber)),
  );
}

/**
 * Stamps `noemata.node.id` and `noemata.node.path` onto every span started
 * under a {@link withNodeTelemetryContext} scope — one processor instead of
 * per-site attribute plumbing, so auto-instrumented fetches and
 * database client spans attribute themselves to the node that ran them.
 *
 * Also stamps `noemata.run.id` from {@link withRunTelemetryContext}, which is
 * independent of the node context: a headless run's spans carry it whether or
 * not an engine node is behind them.
 */
export class NodeContextSpanProcessor implements SpanProcessor {
  onStart(span: Span, parentContext: Context): void {
    const runId = activeRunTelemetryContext(parentContext);
    if (runId !== undefined) {
      span.setAttribute(ATTR_NOEMATA_RUN_ID, runId);
    }

    // By ambient key or inherited from the parent span — see `componentOf`.
    const component = componentOf(parentContext);
    if (component !== undefined) {
      span.setAttribute(ATTR_NOEMATA_COMPONENT, component);
    }

    const node = getNodeTelemetryContext(parentContext);
    if (node) {
      span.setAttribute(ATTR_NOEMATA_NODE_ID, node.nodeId);
      // Lazy, like `semanticSql`: resolved only for a span that is recorded,
      // and by then the owning block's alias is normally registered.
      span.setAttribute(ATTR_NOEMATA_NODE_PATH, node.nodePath());
      if (node.nodeType !== null) {
        span.setAttribute(ATTR_NOEMATA_NODE_TYPE, node.nodeType);
      }
      for (const { field, attribute } of STATEMENT_IDENTITY_FIELDS) {
        const value = node.identity?.[field];
        if (value !== undefined && value !== '') {
          span.setAttribute(attribute, value);
        }
      }
      if (node.renderSessionId !== undefined) {
        span.setAttribute(ATTR_NOEMATA_RENDER_SESSION_ID, node.renderSessionId);
      }
      if (node.renderIndex !== undefined) {
        span.setAttribute(ATTR_NOEMATA_RENDER_INDEX, node.renderIndex);
      }
      if (node.sourceSql !== undefined) {
        span.setAttribute(ATTR_NOEMATA_DB_SOURCE_SQL, node.sourceSql);
      }
      // Lazy: rendered here only because a span is being recorded (the producer
      // never throws — it returns undefined on failure).
      const semantic = node.semanticSql?.();
      if (semantic !== undefined) {
        span.setAttribute(ATTR_NOEMATA_DB_SEMANTIC_SQL, semantic.sql);
        span.setAttribute(ATTR_NOEMATA_DB_SEMANTIC_STATEMENT, semantic.parameterized);
        if (semantic.parameters !== undefined) {
          span.setAttribute(ATTR_NOEMATA_DB_SEMANTIC_PARAMETERS, semantic.parameters);
        }
        if (semantic.levels !== undefined) {
          span.setAttribute(ATTR_NOEMATA_DB_SEMANTIC_LEVELS, semantic.levels);
        }
      }
      if (node.planKey !== undefined) {
        span.setAttribute(ATTR_NOEMATA_DB_PLAN_KEY, node.planKey);
      }
      const workflowRef = workflowRefOf(parentContext);
      if (workflowRef !== undefined) {
        span.setAttribute(ATTR_NOEMATA_WORKFLOW_REF, workflowRef);
      }
      const dbContext = node.dbContext;
      if (dbContext) {
        if (dbContext.timerangeStart !== undefined) {
          span.setAttribute(ATTR_NOEMATA_DB_TIMERANGE_START, dbContext.timerangeStart);
        }
        if (dbContext.timerangeEnd !== undefined) {
          span.setAttribute(ATTR_NOEMATA_DB_TIMERANGE_END, dbContext.timerangeEnd);
        }
        if (dbContext.resolution !== undefined) {
          span.setAttribute(ATTR_NOEMATA_DB_RESOLUTION, dbContext.resolution);
        }
        if (dbContext.timezone !== undefined) {
          span.setAttribute(ATTR_NOEMATA_DB_TIMEZONE, dbContext.timezone);
        }
        if (dbContext.transform !== undefined) {
          span.setAttribute(ATTR_NOEMATA_DB_TRANSFORM, dbContext.transform);
        }
        if (dbContext.filterCount !== undefined) {
          span.setAttribute(ATTR_NOEMATA_DB_FILTER_COUNT, dbContext.filterCount);
        }
        if (dbContext.filters !== undefined) {
          span.setAttribute(ATTR_NOEMATA_DB_FILTERS, dbContext.filters);
        }
        if (dbContext.interval !== undefined) {
          span.setAttribute(ATTR_NOEMATA_DB_INTERVAL, dbContext.interval);
        }
        if (dbContext.selectedEnd !== undefined) {
          span.setAttribute(ATTR_NOEMATA_DB_SELECTED_END, dbContext.selectedEnd);
        }
        if (dbContext.bucketSeconds !== undefined) {
          span.setAttribute(ATTR_NOEMATA_DB_BUCKET_SECONDS, dbContext.bucketSeconds);
        }
        const windowSeconds = queryWindowSeconds(dbContext);
        if (windowSeconds !== undefined) {
          span.setAttribute(ATTR_NOEMATA_DB_WINDOW_SECONDS, windowSeconds);
        }
      }
    }
  }

  onEnd(): void {}

  forceFlush(): Promise<void> {
    return Promise.resolve();
  }

  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}
