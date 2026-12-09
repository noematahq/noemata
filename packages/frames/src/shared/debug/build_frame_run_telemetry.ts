import type { CapturedLog, CapturedSpan } from '@noemata/telemetry';
import {
  ATTR_DB_NAMESPACE,
  ATTR_DB_OPERATION_NAME,
  ATTR_DB_QUERY_TEXT,
  ATTR_DB_RESPONSE_RETURNED_ROWS,
  ATTR_DB_SYSTEM_NAME,
  ATTR_NOEMATA_CANCELLED,
  ATTR_NOEMATA_DB_CACHE,
  ATTR_NOEMATA_DB_EXECUTED_SQL,
  ATTR_NOEMATA_DB_FILTER_COUNT,
  ATTR_NOEMATA_DB_FORMAT,
  ATTR_NOEMATA_DB_INTERVAL,
  ATTR_NOEMATA_DB_PARAMETERS,
  ATTR_NOEMATA_DB_PLAN_ID,
  ATTR_NOEMATA_DB_PROXY_QUEUE_WAIT,
  ATTR_NOEMATA_DB_PROXY_UPSTREAM,
  ATTR_NOEMATA_DB_QUERY_ID,
  ATTR_NOEMATA_DB_QUEUE_WAIT,
  ATTR_NOEMATA_DB_READ_BYTES,
  ATTR_NOEMATA_DB_READ_ROWS,
  ATTR_NOEMATA_DB_RESOLUTION,
  ATTR_NOEMATA_DB_RESOURCES,
  ATTR_NOEMATA_DB_RESPONSE_BYTES,
  ATTR_NOEMATA_DB_MEMORY_USAGE,
  ATTR_NOEMATA_DB_RESULT_ROWS,
  ATTR_NOEMATA_DB_PLAN_KEY,
  ATTR_NOEMATA_DB_SEMANTIC_SQL,
  ATTR_NOEMATA_DB_SERVER_ELAPSED,
  ATTR_NOEMATA_DB_SOURCE_SQL,
  ATTR_NOEMATA_DB_TIMERANGE_END,
  ATTR_NOEMATA_DB_TIMERANGE_START,
  ATTR_NOEMATA_DB_TIMEZONE,
  ATTR_NOEMATA_DB_TOTAL_ROWS_TO_READ,
  ATTR_NOEMATA_DB_TRANSFORM,
  ATTR_NOEMATA_FRAME_ID,
  ATTR_NOEMATA_NODE_ID,
  ATTR_NOEMATA_RENDER_INDEX,
  ATTR_NOEMATA_RENDER_SESSION_ID,
  ATTR_NOEMATA_QUERY_FRAME_ID,
  EVENT_NOEMATA_DB_PLAN_DEMAND,
} from '@noemata/telemetry/semconv';
import { ELEMENT_INSPECTABLE } from '@noemata/frames/shared/blocks/runtime/node.ts';
import type { SnapshotNode } from '../blocks/runtime/snapshot.ts';
import { planId } from '../db/plan_id.ts';
import { decodeResourceUses } from '../db/resource_uses_attribute.ts';
import type { NodeSourceLocation } from '../blocks/runtime/node_source_location.ts';
import type {
  FrameRunTelemetry,
  RunError,
  RunInspectable,
  RunQuery,
  RunQueryContext,
} from './frame_run_telemetry.ts';

/** Id of the single catch-all group for spans attributed to no inspectable. */
export const UNATTRIBUTED_ID = '(unattributed)';

export interface BuildFrameRunTelemetryOptions {
  /** The engine's current snapshot root; the inspectable skeleton comes from it. */
  root: SnapshotNode | null;
  /** Readable id for a snapshot node id (`Engine.readableNodeId`). */
  readableNodeId: (nodeId: string) => string;
  /** Resolves the authored source location for a snapshot node ID. */
  resolveSource: (nodeId: string) => NodeSourceLocation | undefined;
  /** Captured finished spans (the in-memory telemetry capture). */
  spans: readonly CapturedSpan[];
  /** Captured log records (the in-memory telemetry capture). */
  logs: readonly CapturedLog[];
  /** Filters spans to this frame ID. Omit for captures scoped to one run. */
  currentFrameId?: string;
}

/**
 * Builds the inspectable tree, attaches query spans and error logs by node ID,
 * and groups unattached spans under {@link UNATTRIBUTED_ID}. Each query whose
 * plan has a `noemata.db.plan_demand` record in `logs` carries the record's
 * body as `RunQuery.demand`, matched by plan ID. The capture that holds
 * `logs` owns the records, so Clear removes them. Only the plans of the
 * queries that the build attaches reach the result.
 */
export function buildFrameRunTelemetry({
  root,
  readableNodeId,
  resolveSource,
  spans,
  logs,
  currentFrameId,
}: BuildFrameRunTelemetryOptions): FrameRunTelemetry {
  const inspectables: RunInspectable[] = [];
  collectInspectables(root, { readableNodeId, resolveSource }, inspectables);

  const byId = new Map<string, RunInspectable>();
  indexInspectables(inspectables, byId);
  const synthetic = new Map<string, RunInspectable>();

  // Deepest inspectable whose readable id is an ancestor of `nodePath`, or
  // undefined when the span belongs to no rendered inspectable.
  const findInspectable = (nodePath: string): RunInspectable | undefined => {
    for (let path = nodePath; ;) {
      const inspectable = byId.get(path);
      if (inspectable) {
        return inspectable;
      }
      const cut = path.lastIndexOf('/');
      if (cut === -1) {
        return undefined;
      }
      path = path.slice(0, cut);
    }
  };

  // One catch-all bucket for spans that belong to no rendered inspectable
  // (e.g. a query hoisted onto a machinery node with no declared-id ancestor),
  // so unattributed work shows in a single group rather than scattered across
  // one bucket per positional node path.
  let unattributed: RunInspectable | undefined;
  const syntheticBucket = (): RunInspectable => {
    if (!unattributed) {
      unattributed = { id: UNATTRIBUTED_ID, queries: [], errors: [], children: [] };
      synthetic.set(UNATTRIBUTED_ID, unattributed);
    }
    return unattributed;
  };

  const target = (nodePath: string): RunInspectable =>
    findInspectable(nodePath) ?? syntheticBucket();

  const spanNodePaths = new Map<string, string>();
  let loadStart = Infinity;
  const demands = planDemands(logs);

  for (const span of spans) {
    const attrs = span.attributes;
    const nodeId = attrs[ATTR_NOEMATA_NODE_ID];
    if (typeof nodeId !== 'string') {
      continue;
    }
    // Spans carry the positional node id (declared-id aliases register only
    // after a block's first cycle); resolve to the readable path at read time.
    const nodePath = readableNodeId(nodeId);

    // A span from another frame (a previously-viewed frame still in the page
    // buffer) is foreign — drop it unless it lands on a live inspectable. A
    // composed sub-frame carries its own instance id but renders under the
    // current tree, so its spans DO hit a real inspectable and survive; a
    // stale frame's spans fall into synthetic buckets and are cut here.
    const spanFrameId = asString(attrs[ATTR_NOEMATA_FRAME_ID]);
    const inspectable = findInspectable(nodePath);
    const foreign =
      currentFrameId !== undefined && spanFrameId !== undefined && spanFrameId !== currentFrameId;
    if (foreign && !inspectable) {
      continue;
    }

    // Register EVERY kept node-owned span's path — not just query spans — so an
    // exception log correlated to a non-query span still resolves its node.
    spanNodePaths.set(span.spanId, nodePath);

    // A query span is any DB-client span (recognized by `db.system.name`,
    // which the in-memory fast path also stamps once it accepts a query, so
    // locally-served queries aren't dropped).
    if (attrs[ATTR_DB_SYSTEM_NAME] === undefined) {
      continue;
    }

    const compiledSQL = asString(attrs[ATTR_DB_QUERY_TEXT]) ?? '';
    const executedSQL = asString(attrs[ATTR_NOEMATA_DB_EXECUTED_SQL]);
    const semanticSQL = asString(attrs[ATTR_NOEMATA_DB_SEMANTIC_SQL]);
    const planKey = asString(attrs[ATTR_NOEMATA_DB_PLAN_KEY]);
    // The most readable authored form for labels: the authored SQL when the
    // query was SQL-authored, else the semantic (against-the-view) SQL, else
    // the compiled statement. The flyout shows the authored source snippet
    // (from the owner) and the semantic/executed layers separately.
    const sourceSQL = asString(attrs[ATTR_NOEMATA_DB_SOURCE_SQL]) ?? semanticSQL ?? compiledSQL;
    const status: RunQuery['status'] =
      attrs[ATTR_NOEMATA_CANCELLED] === true ? 'cancelled' : span.error ? 'error' : 'ok';
    const context = buildQueryContext(attrs);
    const parameters = parseParameters(attrs[ATTR_NOEMATA_DB_PARAMETERS]);
    const resources = decodeResourceUses(attrs[ATTR_NOEMATA_DB_RESOURCES]);
    const demand =
      planKey === undefined || demands.length === 0 ? undefined : demandOf(demands, planKey);
    const query: RunQuery = {
      id: span.spanId,
      sourceSQL,
      owner: {
        id: inspectable?.id ?? UNATTRIBUTED_ID,
        ...(inspectable?.source && { source: inspectable.source }),
      },
      compiledSQL,
      ...(semanticSQL !== undefined && { semanticSQL }),
      ...(planKey !== undefined && { planKey }),
      ...(executedSQL !== undefined && { executedSQL }),
      ...(context && { context }),
      start: span.startMs,
      end: span.endMs,
      status,
      ...(asString(attrs[ATTR_NOEMATA_DB_CACHE]) !== undefined && {
        cache: asString(attrs[ATTR_NOEMATA_DB_CACHE]),
      }),
      ...(asNumber(attrs[ATTR_DB_RESPONSE_RETURNED_ROWS]) !== undefined && {
        returnedRows: asNumber(attrs[ATTR_DB_RESPONSE_RETURNED_ROWS]),
      }),
      ...(asNumber(attrs[ATTR_NOEMATA_DB_RESPONSE_BYTES]) !== undefined && {
        responseBytes: asNumber(attrs[ATTR_NOEMATA_DB_RESPONSE_BYTES]),
      }),
      ...(asString(attrs[ATTR_DB_OPERATION_NAME]) !== undefined && {
        operation: asString(attrs[ATTR_DB_OPERATION_NAME]),
      }),
      ...(asString(attrs[ATTR_NOEMATA_DB_FORMAT]) !== undefined && {
        format: asString(attrs[ATTR_NOEMATA_DB_FORMAT]),
      }),
      ...(asString(attrs[ATTR_DB_NAMESPACE]) !== undefined && {
        database: asString(attrs[ATTR_DB_NAMESPACE]),
      }),
      ...(spanFrameId !== undefined && { frameId: spanFrameId }),
      ...(asString(attrs[ATTR_NOEMATA_QUERY_FRAME_ID]) !== undefined && {
        queryFrameId: asString(attrs[ATTR_NOEMATA_QUERY_FRAME_ID]),
      }),
      ...(asString(attrs[ATTR_NOEMATA_RENDER_SESSION_ID]) !== undefined && {
        renderSessionId: asString(attrs[ATTR_NOEMATA_RENDER_SESSION_ID]),
      }),
      ...(asNumber(attrs[ATTR_NOEMATA_RENDER_INDEX]) !== undefined && {
        renderIndex: asNumber(attrs[ATTR_NOEMATA_RENDER_INDEX]),
      }),
      ...(asString(attrs[ATTR_NOEMATA_DB_QUERY_ID]) !== undefined && {
        queryId: asString(attrs[ATTR_NOEMATA_DB_QUERY_ID]),
      }),
      ...(asNumber(attrs[ATTR_NOEMATA_DB_READ_ROWS]) !== undefined && {
        scannedRows: asNumber(attrs[ATTR_NOEMATA_DB_READ_ROWS]),
      }),
      ...(asNumber(attrs[ATTR_NOEMATA_DB_READ_BYTES]) !== undefined && {
        scannedBytes: asNumber(attrs[ATTR_NOEMATA_DB_READ_BYTES]),
      }),
      ...(asNumber(attrs[ATTR_NOEMATA_DB_TOTAL_ROWS_TO_READ]) !== undefined && {
        totalRowsToRead: asNumber(attrs[ATTR_NOEMATA_DB_TOTAL_ROWS_TO_READ]),
      }),
      ...(asNumber(attrs[ATTR_NOEMATA_DB_RESULT_ROWS]) !== undefined && {
        resultRows: asNumber(attrs[ATTR_NOEMATA_DB_RESULT_ROWS]),
      }),
      ...(asNumber(attrs[ATTR_NOEMATA_DB_SERVER_ELAPSED]) !== undefined && {
        serverElapsedMs: asNumber(attrs[ATTR_NOEMATA_DB_SERVER_ELAPSED])! * 1000,
      }),
      ...(asNumber(attrs[ATTR_NOEMATA_DB_QUEUE_WAIT]) !== undefined && {
        queueWaitMs: asNumber(attrs[ATTR_NOEMATA_DB_QUEUE_WAIT])! * 1000,
      }),
      ...(asNumber(attrs[ATTR_NOEMATA_DB_PROXY_QUEUE_WAIT]) !== undefined && {
        proxyQueueWaitMs: asNumber(attrs[ATTR_NOEMATA_DB_PROXY_QUEUE_WAIT])! * 1000,
      }),
      ...(asNumber(attrs[ATTR_NOEMATA_DB_PROXY_UPSTREAM]) !== undefined && {
        proxyUpstreamMs: asNumber(attrs[ATTR_NOEMATA_DB_PROXY_UPSTREAM])! * 1000,
      }),
      ...(asNumber(attrs[ATTR_NOEMATA_DB_MEMORY_USAGE]) !== undefined && {
        memoryBytes: asNumber(attrs[ATTR_NOEMATA_DB_MEMORY_USAGE]),
      }),
      ...(parameters !== undefined && { parameters }),
      ...(resources !== undefined && { resources }),
      ...(demand !== undefined && { demand }),
    };
    (inspectable ?? syntheticBucket()).queries.push(query);
    loadStart = Math.min(loadStart, span.startMs);
  }

  let errorSeq = 0;
  for (const log of logs) {
    if (!log.error) {
      continue;
    }
    const ownNodeId = log.attributes[ATTR_NOEMATA_NODE_ID];
    const isNodeError = typeof ownNodeId === 'string';
    const spanPath = log.spanId !== undefined ? spanNodePaths.get(log.spanId) : undefined;
    const nodePath = isNodeError ? readableNodeId(ownNodeId) : spanPath;
    if (nodePath === undefined) {
      continue;
    }

    const stack = asString(log.attributes['exception.stacktrace']);
    const error: RunError = {
      // The sequence keeps ids unique when two distinct errors land on the
      // same node in the same millisecond (used as a React list key).
      id: `${nodePath}:${log.timeMs}:${errorSeq++}`,
      name: asString(log.attributes['exception.type']) ?? 'Error',
      message: log.body ?? asString(log.attributes['exception.message']) ?? '',
      ...(stack !== undefined && { stack }),
      queryIds: !isNodeError && log.spanId !== undefined ? [log.spanId] : [],
    };
    upsertError(target(nodePath).errors, error);
  }

  sortQueries(inspectables);
  const syntheticSorted = [...synthetic.values()];
  sortQueries(syntheticSorted);
  syntheticSorted.sort(
    (a, b) => (a.queries[0]?.start ?? Infinity) - (b.queries[0]?.start ?? Infinity),
  );

  return {
    inspectables: [...inspectables, ...syntheticSorted],
    loadStart: Number.isFinite(loadStart) ? loadStart : 0,
  };
}

/** The engine lookups {@link collectInspectables} resolves each boundary through. */
interface InspectableResolvers {
  readableNodeId: (nodeId: string) => string;
  resolveSource: (nodeId: string) => NodeSourceLocation | undefined;
}

/** Collects nested inspectable boundaries, including deferred nodes that are loading or failed. */
function collectInspectables(
  value: unknown,
  resolvers: InspectableResolvers,
  out: RunInspectable[],
): void {
  if (value === null || value === undefined || typeof value !== 'object') {
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectInspectables(item, resolvers, out);
    }
    return;
  }
  if (isSnapshotNode(value)) {
    if (value.type === ELEMENT_INSPECTABLE) {
      const source = resolvers.resolveSource(value.id);
      const inspectable: RunInspectable = {
        id: resolvers.readableNodeId(value.id),
        ...(source && { source }),
        queries: [],
        errors: [],
        children: [],
      };
      out.push(inspectable);
      collectInspectables(value.props?.children, resolvers, inspectable.children);
      return;
    }
    collectInspectables(value.props?.children, resolvers, out);
    return;
  }
  for (const item of Object.values(value)) {
    collectInspectables(item, resolvers, out);
  }
}

function isSnapshotNode(value: object): value is SnapshotNode {
  return 'type' in value && 'id' in value && typeof (value as SnapshotNode).type === 'string';
}

function indexInspectables(nodes: RunInspectable[], byId: Map<string, RunInspectable>): void {
  for (const node of nodes) {
    byId.set(node.id, node);
    indexInspectables(node.children, byId);
  }
}

/** Sort every inspectable's queries by start time, recursively. */
function sortQueries(nodes: RunInspectable[]): void {
  for (const node of nodes) {
    node.queries.sort((a, b) => a.start - b.start);
    sortQueries(node.children);
  }
}

/** Merges matching errors and their query IDs, or appends a new error. */
function upsertError(errors: RunError[], error: RunError): void {
  const index = errors.findIndex((candidate) => isSameFailure(candidate.message, error.message));
  if (index === -1) {
    errors.push(error);
    return;
  }
  const existing = errors[index];
  const kept = error.message.length >= existing.message.length ? error : existing;
  errors[index] = { ...kept, queryIds: [...new Set([...existing.queryIds, ...error.queryIds])] };
}

/** Matches identical messages or messages where one extends the other by whole lines. */
function isSameFailure(a: string, b: string): boolean {
  const left = a.trimEnd();
  const right = b.trimEnd();
  const [shorter, longer] = left.length <= right.length ? [left, right] : [right, left];
  return shorter === longer || longer.startsWith(`${shorter}\n`);
}

/** The plan ID and body of each `noemata.db.plan_demand` record in `logs`, oldest first. */
function planDemands(logs: readonly CapturedLog[]): { plan: string; body: string }[] {
  const demands: { plan: string; body: string }[] = [];
  for (const log of logs) {
    const plan = log.attributes[ATTR_NOEMATA_DB_PLAN_ID];
    if (
      log.eventName === EVENT_NOEMATA_DB_PLAN_DEMAND &&
      typeof plan === 'string' &&
      log.body !== undefined
    ) {
      demands.push({ plan, body: log.body });
    }
  }
  return demands;
}

/** The body of the latest record in `demands` of the plan of `planKey`. */
function demandOf(demands: readonly { plan: string; body: string }[], planKey: string) {
  const plan = planId(planKey);
  return demands.findLast((record) => record.plan === plan)?.body;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined;
}

/** Lift the `noemata.db.*` query-context attributes, or undefined when none present. */
function buildQueryContext(attrs: CapturedSpan['attributes']): RunQueryContext | undefined {
  const context: RunQueryContext = {
    ...(asNumber(attrs[ATTR_NOEMATA_DB_TIMERANGE_START]) !== undefined && {
      timerangeStart: asNumber(attrs[ATTR_NOEMATA_DB_TIMERANGE_START]),
    }),
    ...(asNumber(attrs[ATTR_NOEMATA_DB_TIMERANGE_END]) !== undefined && {
      timerangeEnd: asNumber(attrs[ATTR_NOEMATA_DB_TIMERANGE_END]),
    }),
    ...(asString(attrs[ATTR_NOEMATA_DB_RESOLUTION]) !== undefined && {
      resolution: asString(attrs[ATTR_NOEMATA_DB_RESOLUTION]),
    }),
    ...(asString(attrs[ATTR_NOEMATA_DB_TIMEZONE]) !== undefined && {
      timezone: asString(attrs[ATTR_NOEMATA_DB_TIMEZONE]),
    }),
    ...(asString(attrs[ATTR_NOEMATA_DB_TRANSFORM]) !== undefined && {
      transform: asString(attrs[ATTR_NOEMATA_DB_TRANSFORM]),
    }),
    ...(asNumber(attrs[ATTR_NOEMATA_DB_FILTER_COUNT]) !== undefined && {
      filterCount: asNumber(attrs[ATTR_NOEMATA_DB_FILTER_COUNT]),
    }),
    ...(asString(attrs[ATTR_NOEMATA_DB_INTERVAL]) !== undefined && {
      interval: asString(attrs[ATTR_NOEMATA_DB_INTERVAL]),
    }),
  };
  return Object.keys(context).length > 0 ? context : undefined;
}

function parseParameters(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}
