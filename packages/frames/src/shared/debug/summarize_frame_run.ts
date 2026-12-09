import type { FrameRunTelemetry, RunInspectable, RunQuery } from './frame_run_telemetry.ts';
import {
  flattenInspectables,
  isBackendExecution,
  isInMemoryQuery,
  totalQueryDurationMs,
} from './run_telemetry_utils.ts';

/** Summary totals for one frame run. */
export interface FrameRunSummary {
  /** Number of queries executed by the backend. */
  queryCount: number;
  /** Number of reads served by a shared or completed query-cache entry. */
  cachedQueryCount: number;
  /** Number of queries served from the in-process cache. */
  inMemoryQueryCount: number;
  /** Sum of executed query durations in milliseconds. */
  dbTimeMs: number;
  /** Rows the backend scanned across the run, when any query reported it. */
  scannedRows?: number;
  /** Bytes the backend scanned across the run, when any query reported it. */
  scannedBytes?: number;
  /** Number of runtime errors recorded against the run's blocks. */
  errorCount: number;
  /** Epoch milliseconds when the last query finished, or `0` when none ran. */
  loadEnd: number;
  /** Union of the reported query time windows. */
  timerange?: { start: number; end: number };
}

/** Summarizes a frame run's captured telemetry. */
export function summarizeFrameRun(telemetry: FrameRunTelemetry): FrameRunSummary {
  const nodes: RunInspectable[] = flattenInspectables(telemetry.inspectables);
  const all: RunQuery[] = nodes.flatMap((node) => node.queries);
  // Cached reads carry the time window even when they do not execute a query.
  const backend = all.filter((query) => !isInMemoryQuery(query));
  const executed = backend.filter(isBackendExecution);

  return {
    queryCount: executed.length,
    cachedQueryCount: backend.length - executed.length,
    inMemoryQueryCount: all.length - backend.length,
    dbTimeMs: totalQueryDurationMs(executed),
    ...optionalSum(executed, (query) => query.scannedRows, 'scannedRows'),
    ...optionalSum(executed, (query) => query.scannedBytes, 'scannedBytes'),
    errorCount: nodes.reduce((total, node) => total + node.errors.length, 0),
    loadEnd: backend.reduce((latest, query) => Math.max(latest, query.end), 0),
    ...timerangeOf(backend),
  };
}

/** Sums a reported field and omits it when no query reported a value. */
function optionalSum<K extends string>(
  queries: readonly RunQuery[],
  pick: (query: RunQuery) => number | undefined,
  key: K,
): Partial<Record<K, number>> {
  let total = 0;
  let reported = false;
  for (const query of queries) {
    const value = pick(query);
    if (value !== undefined) {
      total += value;
      reported = true;
    }
  }
  return reported ? ({ [key]: total } as Record<K, number>) : {};
}

/** Returns the union of the query time windows. */
function timerangeOf(queries: readonly RunQuery[]): Pick<FrameRunSummary, 'timerange'> {
  let start: number | undefined;
  let end: number | undefined;
  for (const query of queries) {
    const { timerangeStart, timerangeEnd } = query.context ?? {};
    if (timerangeStart !== undefined) {
      start = start === undefined ? timerangeStart : Math.min(start, timerangeStart);
    }
    if (timerangeEnd !== undefined) {
      end = end === undefined ? timerangeEnd : Math.max(end, timerangeEnd);
    }
  }
  return start !== undefined && end !== undefined ? { timerange: { start, end } } : {};
}
