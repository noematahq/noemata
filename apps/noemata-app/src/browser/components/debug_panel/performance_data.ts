import type { WaterfallEvent } from '@noemata/frames/shared/blocks/nodes/blocks/waterfall/waterfall_element.ts';
import type { RunInspectable, RunQuery } from '@noemata/frames/shared/debug/frame_run_telemetry.ts';
import {
  isInMemoryQuery,
  querySourceLabel,
} from '@noemata/frames/shared/debug/run_telemetry_utils.ts';
import { queryPhases } from './query_phases.ts';

/** The waterfall events plus a lookup from a query bar's event id to its query. */
export interface PerformanceData {
  events: WaterfallEvent[];
  queriesByEventId: Map<string, RunQuery>;
}

/**
 * Flattens the inspectable tree into waterfall events: one bar per query
 * invocation, nested under a bar per inspectable spanning its subtree's
 * activity. Inspectables whose subtree ran nothing are skipped; each query bar
 * is divided into the phases {@link queryPhases} reports, and errored queries
 * color their bars `error`. Returns the parent before its children so
 * the waterfall's tree builder sees them in render order. Records each query
 * bar's id → query so a bar click can open its span detail.
 */
function collectEvents(
  node: RunInspectable,
  parentId: string | null,
  out: WaterfallEvent[],
  queriesByEventId: Map<string, RunQuery>,
): { min: number; max: number } | null {
  let min = Infinity;
  let max = -Infinity;

  const queryEvents: WaterfallEvent[] = [];
  for (const query of node.queries) {
    // Responses served from Noemata's in-memory cache never left the process —
    // no round-trip, sub-millisecond — so they add only instant noise bars to
    // the waterfall. Omit them; the Inspect ledger still lists them.
    if (isInMemoryQuery(query)) {
      continue;
    }
    const hasError = node.errors.some((error) => error.queryIds.includes(query.id));
    const eventId = `${node.id}:${query.id}`;
    queriesByEventId.set(eventId, query);
    queryEvents.push({
      id: eventId,
      parentId: node.id,
      start: query.start,
      end: query.end,
      duration: query.end - query.start,
      header: {
        label: querySourceLabel(query),
        ...(hasError ? { color: { token: 'error' as const } } : {}),
      },
      // A failed query stays undivided: phases drawn over its bar would hide
      // the error fill, and how its time divided before the failure is of
      // little use.
      segments: hasError ? [] : queryPhases(query),
    });
    min = Math.min(min, query.start);
    max = Math.max(max, query.end);
  }

  const childEvents: WaterfallEvent[] = [];
  for (const child of node.children) {
    const span = collectEvents(child, node.id, childEvents, queriesByEventId);
    if (span) {
      min = Math.min(min, span.min);
      max = Math.max(max, span.max);
    }
  }

  if (!Number.isFinite(min)) {
    return null;
  }
  out.push({
    id: node.id,
    parentId,
    start: min,
    end: max,
    duration: max - min,
    header: { label: node.id },
  });
  out.push(...queryEvents, ...childEvents);
  return { min, max };
}

export function buildPerformanceData(inspectables: RunInspectable[]): PerformanceData {
  const events: WaterfallEvent[] = [];
  const queriesByEventId = new Map<string, RunQuery>();
  for (const node of inspectables) {
    collectEvents(node, null, events, queriesByEventId);
  }
  return { events, queriesByEventId };
}
