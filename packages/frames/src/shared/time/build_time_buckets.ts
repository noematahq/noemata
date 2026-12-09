import { gridBoundaries } from '@noemata/std/timerange/time_grid.ts';
import type { BucketGridSpec } from './bucket_grid_spec.ts';

/**
 * Returns the bucket starts, as epoch milliseconds, that ClickHouse's
 * `toStartOfInterval(timestamp, INTERVAL n unit, tz)` produces over
 * `[start, end)`: the bucket containing `start`, then each following bucket
 * that starts before `end`. See `floorToGrid` for unit alignment.
 *
 * No cap is applied: callers are responsible for choosing a sane
 * `(timerange, interval)` pair. A 1-second interval over a year
 * yields ~31 million buckets and will exhaust memory.
 */
export function buildTimeBuckets({ start, end, interval, timezone }: BucketGridSpec): Float64Array {
  return Float64Array.from(gridBoundaries(start, end, interval, timezone));
}
