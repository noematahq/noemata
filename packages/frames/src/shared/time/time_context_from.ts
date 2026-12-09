import type { Resolution } from '@noemata/std/resolution.ts';
import { applyTimerangeTransform } from '@noemata/std/timerange/apply_timerange_transform.ts';
import { bucketIntervalFrom } from '@noemata/std/timerange/timerange_utils.ts';
import type {
  AbsoluteTimerange,
  TimeInterval,
  TimerangeTransform,
  Timezone,
} from '@noemata/std/timerange/timerange_types.ts';
import type { TimeContext } from '@noemata/table/time_context.ts';

/** Query context fields used to derive a {@link TimeContext}. */
export interface TimeQueryContext {
  timerange?: AbsoluteTimerange;
  transform?: TimerangeTransform;
  resolution?: Resolution;
  timezone?: Timezone;
  interval?: TimeInterval;
}

/** Names of result columns that carry time. */
export interface TimeColumns {
  /** The bucket column, when the query was bucketed. */
  bucketColumn?: string;
  /** The raw timestamp column, when the query returned one. */
  timestampColumn?: string;
}

/**
 * Derives time metadata for a query result. Returns `undefined` when the
 * context has no timerange. Bucket metadata requires both a resolution and
 * a named bucket column.
 */
export function timeContextFrom(
  context: TimeQueryContext,
  columns: TimeColumns,
): TimeContext | undefined {
  const timerange = context.timerange;
  if (timerange === undefined) {
    return undefined;
  }
  const effective = context.transform
    ? applyTimerangeTransform(timerange, context.transform)
    : timerange;
  const interval = bucketIntervalFrom(context);
  return {
    // Copy the range because the returned metadata outlives the query context.
    window: { start: timerange.start, end: timerange.end },
    effective: { start: effective.start, end: effective.end },
    // Expand and window transforms preserve the ambient axis; shift moves it.
    shiftMs:
      context.transform && 'shift' in context.transform ? timerange.start - effective.start : 0,
    timezone: context.timezone ?? 'UTC',
    ...(interval &&
      columns.bucketColumn !== undefined && {
        buckets: { column: columns.bucketColumn, interval: { ...interval } },
      }),
    ...(columns.timestampColumn !== undefined && { timestampColumn: columns.timestampColumn }),
  };
}
