import type { Resolution } from '@noemata/std/resolution.ts';
import { getBucketSize, intervalToMs } from '@noemata/std/timerange/timerange_utils.ts';
import type {
  SyntheticLog,
  SyntheticSpan,
  SyntheticSpanStatus,
  TelemetryConventions,
} from '../frames_integration_context.ts';

/**
 * Differential reference: independent, plain-JS recomputation of the values a
 * frame should produce from a {@link SyntheticSpan} dataset. The suite compares
 * frame output against these — never against hardcoded magic numbers — so the
 * dataset can change without re-blessing snapshots.
 *
 * Storage-shaped values (status code, duration units) are derived through the
 * database-declared {@link TelemetryConventions}, not assumed to be ClickHouse's.
 */

/** Count of spans per service, sorted by service name (neutral; no units). */
export function countByService(
  spans: readonly SyntheticSpan[],
): { ServiceName: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const span of spans) {
    counts.set(span.service, (counts.get(span.service) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([ServiceName, count]) => ({ ServiceName, count }))
    .sort((a, b) => a.ServiceName.localeCompare(b.ServiceName));
}

export interface ServiceAggregate {
  ServiceName: string;
  count: number;
  sumDuration: number;
  avgDuration: number;
  minDuration: number;
  maxDuration: number;
}

/**
 * Per-service aggregates over the given spans, sorted by service name.
 * Durations are expressed in the database's stored unit via
 * {@link TelemetryConventions.durationValue}.
 */
export function serviceAggregates(
  spans: readonly SyntheticSpan[],
  conventions: TelemetryConventions,
): ServiceAggregate[] {
  const byService = new Map<string, SyntheticSpan[]>();
  for (const span of spans) {
    const bucket = byService.get(span.service);
    if (bucket) {
      bucket.push(span);
    } else {
      byService.set(span.service, [span]);
    }
  }

  return [...byService.entries()]
    .map(([service, group]): ServiceAggregate => {
      const durations = group.map((span) => conventions.durationValue(span.durationMs));
      const sum = durations.reduce((acc, value) => acc + value, 0);
      return {
        ServiceName: service,
        count: group.length,
        sumDuration: sum,
        avgDuration: sum / group.length,
        minDuration: Math.min(...durations),
        maxDuration: Math.max(...durations),
      };
    })
    .sort((a, b) => a.ServiceName.localeCompare(b.ServiceName));
}

/** Spans whose neutral status matches `status`. */
export function filterByStatus(
  spans: readonly SyntheticSpan[],
  status: SyntheticSpanStatus,
): SyntheticSpan[] {
  return spans.filter((span) => span.status === status);
}

/** Spans belonging to `service`. */
export function filterByService(spans: readonly SyntheticSpan[], service: string): SyntheticSpan[] {
  return spans.filter((span) => span.service === service);
}

/** Count of spans grouped by the database's stored status code, sorted by code. */
export function countByStatusCode(
  spans: readonly SyntheticSpan[],
  conventions: TelemetryConventions,
): { StatusCode: string; cnt: number }[] {
  const counts = new Map<string, number>();
  for (const span of spans) {
    const code = conventions.statusCode(span.status);
    counts.set(code, (counts.get(code) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([StatusCode, cnt]) => ({ StatusCode, cnt }))
    .sort((a, b) => a.StatusCode.localeCompare(b.StatusCode));
}

/** Count of logs grouped by the database's stored severity text, sorted. */
export function countByLogSeverity(
  logs: readonly SyntheticLog[],
  conventions: TelemetryConventions,
): { SeverityText: string; cnt: number }[] {
  const counts = new Map<string, number>();
  for (const log of logs) {
    const text = conventions.logSeverity(log.severity);
    counts.set(text, (counts.get(text) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([SeverityText, cnt]) => ({ SeverityText, cnt }))
    .sort((a, b) => a.SeverityText.localeCompare(b.SeverityText));
}

/** Count of spans grouped by the database's stored span kind, sorted by kind. */
export function countBySpanKind(
  spans: readonly SyntheticSpan[],
  conventions: TelemetryConventions,
): { SpanKind: string; cnt: number }[] {
  const counts = new Map<string, number>();
  for (const span of spans) {
    const kind = conventions.spanKind(span.kind);
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([SpanKind, cnt]) => ({ SpanKind, cnt }))
    .sort((a, b) => a.SpanKind.localeCompare(b.SpanKind));
}

/**
 * Bucket interval (ms) the frame runtime uses for a `(timerange, resolution)`
 * pair. Mirrors the runtime by delegating to the same `getBucketSize` the
 * query path uses.
 */
export function bucketIntervalMs(start: number, end: number, resolution: Resolution): number {
  return intervalToMs(getBucketSize(start, end, resolution));
}

/**
 * Epoch-aligned bucket start for a timestamp, matching ClickHouse's
 * `toStartOfInterval(..., INTERVAL n SECOND)` (aligned to the unix epoch).
 */
function bucketStartMs(timestampMs: number, intervalMs: number): number {
  return Math.floor(timestampMs / intervalMs) * intervalMs;
}

/**
 * Count of spans per populated bucket, keyed by bucket start (ms). Empty
 * buckets are absent, matching the rows the database returns; the grid a
 * consumer completes them against is {@link expectedBucketGridMs}.
 */
export function countsByBucket(
  spans: readonly SyntheticSpan[],
  intervalMs: number,
): Map<number, number> {
  const counts = new Map<number, number>();
  for (const span of spans) {
    const start = bucketStartMs(span.startMs, intervalMs);
    counts.set(start, (counts.get(start) ?? 0) + 1);
  }
  return counts;
}

/**
 * The full, gap-filled bucket grid (bucket starts as unix ms) for a
 * `(timerange, resolution)` pair.
 *
 * Enumerated independently (epoch-aligned flooring at the resolution's
 * interval) rather than via the runtime's `buildTimeBuckets`, so comparing the
 * densified result against this grid actually verifies the runtime's bucket
 * alignment instead of tautologically matching its own output.
 */
export function expectedBucketGridMs(options: {
  start: number;
  end: number;
  resolution: Resolution;
}): number[] {
  const intervalMs = bucketIntervalMs(options.start, options.end, options.resolution);
  const grid: number[] = [];
  for (
    let bucket = bucketStartMs(options.start, intervalMs);
    bucket < options.end;
    bucket += intervalMs
  ) {
    grid.push(bucket);
  }
  return grid;
}
