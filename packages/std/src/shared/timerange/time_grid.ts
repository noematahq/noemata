import { UnsupportedTimezoneError } from './timerange_errors.ts';
import type { TimeInterval, Timezone } from './timerange_types.ts';

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Monday 1970-01-05, the first week start after the epoch. */
const FIRST_MONDAY = 4 * DAY;

const FIXED_UNIT_MS = {
  milliseconds: 1,
  seconds: SECOND,
  minutes: MINUTE,
  days: DAY,
} as const;

/**
 * The start of the bucket of `interval` that contains `ms`: the value
 * ClickHouse's `toStartOfInterval(t, INTERVAL n unit, timezone)` returns.
 *
 * - Milliseconds, seconds, minutes and days: multiples of the interval from the unix epoch.
 * - Hours: multiples of the interval from each midnight. A day's last bucket is
 *   shorter when the count does not divide 24, and a count of 24 or more gives
 *   one bucket per day.
 * - Weeks: multiples of the interval from Monday 1970-01-05.
 * - Months: multiples of the interval from January 1970.
 * - Years: years whose number is a multiple of the interval.
 */
export function floorToGrid(ms: number, interval: TimeInterval, timezone: Timezone): number {
  return gridBucket(ms, interval, timezone).start;
}

/** `ms` when it is a bucket start of `interval`, otherwise the start of the next bucket. */
export function ceilToGrid(ms: number, interval: TimeInterval, timezone: Timezone): number {
  const bucket = gridBucket(ms, interval, timezone);
  return bucket.start === ms ? ms : bucket.end;
}

/** The start of the bucket that follows the bucket containing `ms`. */
export function nextGridBoundary(ms: number, interval: TimeInterval, timezone: Timezone): number {
  return gridBucket(ms, interval, timezone).end;
}

/** The starts of the buckets that overlap `[start, end)`, ascending. */
export function gridBoundaries(
  start: number,
  end: number,
  interval: TimeInterval,
  timezone: Timezone,
): number[] {
  const boundaries: number[] = [];
  if (end <= start) {
    return boundaries;
  }
  const width = epochGridWidthMs(interval);
  if (width !== null) {
    for (let at = floorToGrid(start, interval, timezone); at < end; at += width) {
      boundaries.push(at);
    }
    return boundaries;
  }
  let bucket = gridBucket(start, interval, timezone);
  while (bucket.start < end) {
    boundaries.push(bucket.start);
    bucket = gridBucket(bucket.end, interval, timezone);
  }
  return boundaries;
}

/**
 * The width of every bucket of `interval` when each bucket start is a multiple
 * of that width from the unix epoch, which makes `Math.floor(ms / width) * width`
 * equal to {@link floorToGrid}. `null` for weeks, months, years, and hour
 * counts that do not divide a day.
 */
export function epochGridWidthMs(interval: TimeInterval): number | null {
  assertCount(interval);
  const { value, unit } = interval;
  switch (unit) {
    case 'milliseconds':
    case 'seconds':
    case 'minutes':
    case 'days':
      return value * FIXED_UNIT_MS[unit];
    case 'hours':
      return 24 % value === 0 ? value * HOUR : null;
    case 'weeks':
    case 'months':
    case 'years':
      return null;
  }
}

/**
 * Whether `interval` divides a day evenly or is a whole number of days. Such an
 * interval has equal buckets that ClickHouse, the epoch and each midnight agree
 * on, so a cadence or bucket width outside this set is refused.
 */
export function dividesDay(interval: TimeInterval): boolean {
  const width = epochGridWidthMs(interval);
  return width !== null && (DAY % width === 0 || width % DAY === 0);
}

/** The bucket `[start, end)` of `interval` that contains `ms`. */
function gridBucket(
  ms: number,
  interval: TimeInterval,
  timezone: Timezone,
): { start: number; end: number } {
  if (timezone !== 'UTC') {
    throw new UnsupportedTimezoneError(timezone);
  }
  assertCount(interval);
  const { value, unit } = interval;
  switch (unit) {
    case 'milliseconds':
    case 'seconds':
    case 'minutes':
    case 'days':
      return fixedBucket(ms, 0, value * FIXED_UNIT_MS[unit]);
    case 'hours': {
      const day = Math.floor(ms / DAY) * DAY;
      const bucket = fixedBucket(ms, day, value * HOUR);
      return { start: bucket.start, end: Math.min(bucket.end, day + DAY) };
    }
    case 'weeks':
      return fixedBucket(ms, FIRST_MONDAY, value * 7 * DAY);
    case 'months': {
      const date = new Date(ms);
      const month = (date.getUTCFullYear() - 1970) * 12 + date.getUTCMonth();
      const first = Math.floor(month / value) * value;
      return { start: Date.UTC(1970, first, 1), end: Date.UTC(1970, first + value, 1) };
    }
    case 'years': {
      const first = Math.floor(new Date(ms).getUTCFullYear() / value) * value;
      return { start: yearStart(first), end: yearStart(first + value) };
    }
  }
}

function fixedBucket(ms: number, anchor: number, width: number): { start: number; end: number } {
  const start = anchor + Math.floor((ms - anchor) / width) * width;
  return { start, end: start + width };
}

/** January 1st of `year`; `Date.UTC` would read years 0–99 as 1900–1999. */
function yearStart(year: number): number {
  const date = new Date(0);
  date.setUTCFullYear(year, 0, 1);
  return date.getTime();
}

function assertCount(interval: TimeInterval): void {
  if (!Number.isInteger(interval.value) || interval.value <= 0) {
    throw new Error(`TimeInterval.value must be a positive integer (got ${interval.value})`);
  }
}
