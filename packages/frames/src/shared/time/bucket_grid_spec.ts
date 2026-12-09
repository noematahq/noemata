import type { TimeInterval, Timezone } from '@noemata/std/timerange/timerange_types.ts';

/**
 * The four inputs that fully determine a bucket grid: half-open
 * timerange, bucket width, and the timezone the database used to
 * align buckets. Threaded through {@link buildTimeBuckets} so client-
 * and server-side bucket boundaries agree by construction.
 */
export interface BucketGridSpec {
  /** Inclusive lower bound (unix ms). */
  start: number;
  /** Exclusive upper bound (unix ms). */
  end: number;
  /** Bucket width, matching the SQL `INTERVAL n unit` clause used server-side. */
  interval: TimeInterval;
  /** Bucket-alignment timezone. Must match the tz the database used to align buckets. */
  timezone: Timezone;
}
