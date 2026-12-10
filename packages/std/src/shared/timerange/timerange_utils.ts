import { getBucketCount, getResolutionClamp, isFixedResolution } from '../resolution.ts';
import type { Resolution, ResolutionClamp } from '../resolution.ts';
import { floorToGrid } from './time_grid.ts';
import { InvalidTimeBoundError } from './timerange_errors.ts';
import {
  DATE_MATH_PATTERN,
  ISO_DATE_PATTERN,
  SUFFIX_TO_UNIT,
  TIME_UNIT_SUFFIXES,
} from './timerange_types.ts';
import type {
  AbsoluteTimerange,
  RelativeTimerange,
  TimeBound,
  TimeInterval,
  Timerange,
  TimeUnit,
} from './timerange_types.ts';

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;

/**
 * Millisecond equivalents for each {@link TimeUnit}.
 *
 * `months` and `years` are **approximations** (30 days, 365 days)
 * since they don't have fixed durations. These are used for bucket
 * snapping in {@link getBucketSize} and display formatting — not for
 * precise calendar arithmetic.
 */
export const TIME_UNIT_MS: Record<TimeUnit, number> = {
  milliseconds: 1,
  seconds: SECOND,
  minutes: MINUTE,
  hours: HOUR,
  days: DAY,
  weeks: WEEK,
  months: 30 * DAY,
  years: 365 * DAY,
};

export function isRelativeTimerange(tr: Timerange): tr is RelativeTimerange {
  return 'from' in tr && 'to' in tr;
}

const MONTH = 30 * DAY;
const YEAR = 365 * DAY;

/**
 * Bucket widths that read well on a time axis, ascending. `getBucketSize` snaps
 * the ideal width to the nearest entry, and a {@link ResolutionClamp} is
 * satisfied by stepping along this ladder rather than by taking the bound
 * verbatim: a clamp bounds the width. A `FixedResolution` requests an exact
 * width and bypasses the ladder.
 */
export const NICE_INTERVALS: readonly (readonly [number, TimeInterval])[] = [
  [1 * SECOND, { value: 1, unit: 'seconds' }],
  [5 * SECOND, { value: 5, unit: 'seconds' }],
  [10 * SECOND, { value: 10, unit: 'seconds' }],
  [30 * SECOND, { value: 30, unit: 'seconds' }],
  [1 * MINUTE, { value: 1, unit: 'minutes' }],
  [2 * MINUTE, { value: 2, unit: 'minutes' }],
  [5 * MINUTE, { value: 5, unit: 'minutes' }],
  [10 * MINUTE, { value: 10, unit: 'minutes' }],
  [15 * MINUTE, { value: 15, unit: 'minutes' }],
  [30 * MINUTE, { value: 30, unit: 'minutes' }],
  [1 * HOUR, { value: 1, unit: 'hours' }],
  [2 * HOUR, { value: 2, unit: 'hours' }],
  [4 * HOUR, { value: 4, unit: 'hours' }],
  [6 * HOUR, { value: 6, unit: 'hours' }],
  [12 * HOUR, { value: 12, unit: 'hours' }],
  [1 * DAY, { value: 1, unit: 'days' }],
  [2 * DAY, { value: 2, unit: 'days' }],
  [1 * WEEK, { value: 1, unit: 'weeks' }],
  [2 * WEEK, { value: 2, unit: 'weeks' }],
  [1 * MONTH, { value: 1, unit: 'months' }],
  [3 * MONTH, { value: 3, unit: 'months' }],
  [6 * MONTH, { value: 6, unit: 'months' }],
  [1 * YEAR, { value: 1, unit: 'years' }],
];

/**
 * The time fields {@link bucketIntervalFrom} reads. Declared structurally so
 * the query layer's contexts — `DBQueryContext`, `QueryRenderContext`,
 * `TimeQueryContext` — all satisfy it without this module knowing them.
 */
interface BucketedQueryFields {
  timerange?: AbsoluteTimerange;
  resolution?: Resolution;
  interval?: TimeInterval;
}

/**
 * The bucket width a query context carries, or `undefined` for a context that
 * describes no bucketed query (no window, or no resolution).
 *
 * Throws when the context asks for buckets but names no width. The width is
 * derived once, where the query is compiled, and every consumer reads it from
 * the context, so a context arriving here without one lost it on the way.
 * Deriving a replacement would answer with a width the SQL may not have used.
 */
export function bucketIntervalFrom(context: BucketedQueryFields): TimeInterval | undefined {
  if (context.timerange === undefined || context.resolution === undefined) {
    return undefined;
  }
  if (context.interval === undefined) {
    throw new Error(
      `A query context with a timerange and a resolution must carry the \`interval\` derived ` +
        `from them; received resolution ${JSON.stringify(context.resolution)} with none.`,
    );
  }
  return context.interval;
}

/**
 * The bucket width a resolution resolves to over `[start, end)`: a leveled
 * resolution's ideal width (window over bucket count) snapped to the ladder
 * and held inside its clamp, or a fixed resolution's interval verbatim.
 */
export function getBucketSize(start: number, end: number, resolution: Resolution): TimeInterval {
  if (isFixedResolution(resolution)) {
    return { ...resolution.interval };
  }
  const numBuckets = getBucketCount(resolution);

  const rangeMs = end - start;
  const idealMs = rangeMs / Math.max(numBuckets, 1);

  let best = NICE_INTERVALS[0]!;
  let bestDist = Math.abs(NICE_INTERVALS[0]![0] - idealMs);

  for (let i = 1; i < NICE_INTERVALS.length; i++) {
    const dist = Math.abs(NICE_INTERVALS[i]![0] - idealMs);
    if (dist < bestDist) {
      best = NICE_INTERVALS[i]!;
      bestDist = dist;
    }
  }

  // Copied, never handed out by reference: the result is either an entry of the
  // module-level ladder or one of the caller's own authored clamp bounds, and a
  // consumer mutating what it got back would corrupt the ladder for every later
  // query, or the frame document itself.
  return { ...applyResolutionClamp(best[1], getResolutionClamp(resolution)) };
}

/**
 * Hold a bucket width inside its clamp's bounds.
 *
 * Each bound is satisfied by the nearest ladder step that respects it, falling
 * back to the authored interval when the ladder cannot reach (a floor above a
 * year, a ceiling below a second). `min_interval` is applied last, so a
 * contradictory clamp (`min_interval` above `max_interval`) resolves to the
 * floor — the bound that keeps per-bucket deltas defined.
 */
function applyResolutionClamp(
  interval: TimeInterval,
  clamp: ResolutionClamp | undefined,
): TimeInterval {
  if (!clamp) {
    return interval;
  }

  let result = interval;

  if (clamp.max_interval) {
    const maxMs = intervalToMs(clamp.max_interval);
    if (intervalToMs(result) > maxMs) {
      const stepDown = NICE_INTERVALS.filter(([ms]) => ms <= maxMs).at(-1);
      result = stepDown ? stepDown[1] : clamp.max_interval;
    }
  }

  if (clamp.min_interval) {
    const minMs = intervalToMs(clamp.min_interval);
    if (intervalToMs(result) < minMs) {
      const stepUp = NICE_INTERVALS.find(([ms]) => ms >= minMs);
      result = stepUp ? stepUp[1] : clamp.min_interval;
    }
  }

  return result;
}

export function intervalToMs(interval: TimeInterval): number {
  return interval.value * TIME_UNIT_MS[interval.unit];
}

/** Units a fractional interval is rewritten in, largest first. */
const WHOLE_INTERVAL_UNITS: readonly TimeUnit[] = [
  'weeks',
  'days',
  'hours',
  'minutes',
  'seconds',
  'milliseconds',
];

/**
 * Returns `interval` in the largest unit that represents it as a whole value.
 * Fractional milliseconds are rounded to the nearest millisecond.
 */
export function wholeTimeInterval(interval: TimeInterval): TimeInterval {
  if (Number.isInteger(interval.value)) {
    return interval;
  }
  const ms = Math.round(intervalToMs(interval));
  const unit = WHOLE_INTERVAL_UNITS.find((candidate) => ms % TIME_UNIT_MS[candidate] === 0)!;
  return { value: ms / TIME_UNIT_MS[unit], unit };
}

const DATE_MATH_TERM = new RegExp(`([+-])(\\d+)(${TIME_UNIT_SUFFIXES})`, 'g');

/** Resolve a {@link TimeBound} to an absolute unix millisecond timestamp. */
export function resolveTimeBound(bound: TimeBound, now: number): number {
  if (typeof bound === 'string') {
    return resolveTimeBoundString(bound, now);
  }
  return now + intervalToMs(bound);
}

/** A datetime with a time component (`T`/space separator), e.g. not a bare date. */
const ISO_HAS_TIME = /[T ]\d{2}:/;
/** A trailing timezone designator (`Z` or `±HH[:]MM`). */
const ISO_HAS_TIMEZONE = /(?:Z|[+-]\d{2}:?\d{2})$/;

/**
 * Parses an ISO value with timezone-less datetimes interpreted as UTC. Bare
 * dates are already interpreted as UTC by `Date.parse`.
 */
function parseUtc(value: string): number {
  const normalized =
    ISO_HAS_TIME.test(value) && !ISO_HAS_TIMEZONE.test(value)
      ? `${value.replace(' ', 'T')}Z`
      : value;
  return Date.parse(normalized);
}

/**
 * Returns the ISO-8601 time bound as Unix milliseconds, or `undefined` when
 * `value` is not a valid ISO instant.
 */
export function parseIsoInstant(value: string): number | undefined {
  if (!ISO_DATE_PATTERN.test(value)) {
    return undefined;
  }
  const ms = parseUtc(value);
  return Number.isNaN(ms) ? undefined : ms;
}

/**
 * Resolve the string form of a {@link TimeBound} — either date math
 * (`now`, `now-2d`, `now-1d/d`) relative to `now`, or an ISO-8601 timestamp.
 */
function resolveTimeBoundString(value: string, now: number): number {
  if (DATE_MATH_PATTERN.test(value)) {
    return resolveDateMath(value, now);
  }
  const ms = parseUtc(value);
  if (Number.isNaN(ms)) {
    throw new InvalidTimeBoundError(value);
  }
  return ms;
}

function resolveDateMath(value: string, now: number): number {
  const slashIndex = value.indexOf('/');
  const offsets = slashIndex === -1 ? value : value.slice(0, slashIndex);
  const rounding = slashIndex === -1 ? undefined : value.slice(slashIndex + 1);

  let result = now;
  for (const [, sign, magnitude, suffix] of offsets.matchAll(DATE_MATH_TERM)) {
    const ms = Number(magnitude) * TIME_UNIT_MS[SUFFIX_TO_UNIT[suffix!]!];
    result += sign === '-' ? -ms : ms;
  }

  return rounding
    ? floorToGrid(result, { value: 1, unit: SUFFIX_TO_UNIT[rounding]! }, 'UTC')
    : result;
}

/**
 * Resolve a relative `from` / `to` pair into a {@link RelativeTimerange},
 * computing absolute `start` / `end` against `now` (defaults to the current
 * time). Keeps the relative bounds so the range stays "relative to now" and
 * can be re-resolved (e.g. when restored from a URL).
 */
export function resolveRelativeTimerange(
  from: TimeBound,
  to: TimeBound,
  now: number = Date.now(),
): RelativeTimerange {
  return {
    start: resolveTimeBound(from, now),
    end: resolveTimeBound(to, now),
    from,
    to,
  };
}

/**
 * A materialized "now"-tracking range is considered stale once this much
 * wall-clock time has elapsed past its frozen upper bound. Relative ranges are
 * resolved once (at apply time) and not re-materialized until written again, so
 * their `end` drifts into the past as time advances; this is the grace period
 * before a refresh is suggested.
 */
export const STALE_TIMERANGE_THRESHOLD_MS = 60_000;

/**
 * Whether a bound denotes the current instant ("now" / a zero offset from now),
 * as opposed to a fixed timestamp or a rounded point like `now/d`. Resolved
 * against `now` so that rounding bounds (which only coincide with `now` on a
 * unit boundary) are correctly excluded.
 */
export function isNowBound(bound: TimeBound, now: number = Date.now()): boolean {
  return resolveTimeBound(bound, now) === now;
}

/**
 * Whether a range's upper bound tracks "now" — i.e. it is relative and its `to`
 * bound denotes the current instant. These are the ranges whose data goes stale
 * as wall-clock time advances past their frozen `end`.
 */
export function tracksNow(tr: Timerange, now: number = Date.now()): tr is RelativeTimerange {
  return isRelativeTimerange(tr) && isNowBound(tr.to, now);
}

/**
 * Whether a now-tracking range's materialized `end` has fallen more than
 * {@link STALE_TIMERANGE_THRESHOLD_MS} behind the current time. Absolute ranges
 * and ranges whose upper bound isn't "now" are never stale.
 */
export function isTimerangeStale(tr: Timerange, now: number = Date.now()): boolean {
  return tracksNow(tr, now) && now - tr.end > STALE_TIMERANGE_THRESHOLD_MS;
}
