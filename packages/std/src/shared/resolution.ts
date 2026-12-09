import { ts } from '@noemata/tinyschema';
import type { TimeInterval } from './timerange/timerange_types.ts';
import {
  positiveTimeIntervalSchema,
  SUFFIX_TO_UNIT,
  TIME_UNIT_SUFFIXES,
  UNIT_TO_SUFFIX,
} from './timerange/timerange_types.ts';

/**
 * Display resolution level — determines the target number of buckets
 * for time-series visualizations. Independent of the time range.
 */
type ResolutionLevel = 'low' | 'high';

const resolutionLevelSchema = ts.exact<ResolutionLevel>()(
  ts.def('ResolutionLevel', ts.string(['low', 'high'])),
);

/**
 * Bounds on the bucket width a {@link ResolutionLevel} may resolve to.
 *
 * The level sets a target bucket *count*, so the width it produces shrinks with
 * the window. `min_interval` puts a floor under that width — the reason it
 * exists is that a bucket narrower than the source's emission cadence holds at
 * most one sample, which leaves any per-bucket delta or span undefined (a 5m
 * window at `high` buckets at 5s against a 30s scrape). Floor it at a small
 * multiple of the cadence and the series stays defined at any window.
 *
 * `max_interval` is the opposite guard: it keeps a wide window from collapsing
 * into buckets so coarse the shape is lost.
 */
export interface ResolutionClamp {
  min_interval?: TimeInterval;
  max_interval?: TimeInterval;
}

const resolutionClampSchema = ts.exact<ResolutionClamp>()(
  ts.def(
    'ResolutionClamp',
    ts.object(
      {
        min_interval: positiveTimeIntervalSchema,
        max_interval: positiveTimeIntervalSchema,
      },
      { additionalProperties: false },
    ),
  ),
);

/**
 * A resolution that targets a bucket count: a bare {@link ResolutionLevel},
 * or a level carrying a {@link ResolutionClamp} on the bucket width it may
 * resolve to.
 */
export type LeveledResolution =
  ResolutionLevel | { low: ResolutionClamp } | { high: ResolutionClamp };

/**
 * A resolution that names the bucket width outright. The width is used
 * verbatim at every window, so the bucket count grows with the window; use
 * it where the buckets must match a known grid (a scheduled evaluation, a
 * comparison against another fixed-width series), and a level elsewhere.
 */
export interface FixedResolution {
  interval: TimeInterval;
}

/**
 * Display resolution: a {@link LeveledResolution} (a bucket count, optionally
 * bounded) or a {@link FixedResolution} (an exact bucket width).
 *
 * @example
 * ```json
 * "high"
 * { "high": { "min_interval": { "value": 1, "unit": "minutes" } } }
 * { "interval": { "value": 5, "unit": "minutes" } }
 * ```
 */
export type Resolution = LeveledResolution | FixedResolution;

export const resolutionSchema = ts.exact<Resolution>()(
  ts.def(
    'Resolution',
    // Each object branch is closed: an unknown sibling key is a misplaced bound
    // (`{ high: {}, min_interval: … }`) or a typo, and left open it would
    // validate while doing nothing.
    ts.oneOf([
      resolutionLevelSchema,
      ts.robject({ low: resolutionClampSchema }, { additionalProperties: false }),
      ts.robject({ high: resolutionClampSchema }, { additionalProperties: false }),
      ts.robject({ interval: positiveTimeIntervalSchema }, { additionalProperties: false }),
    ]),
  ),
);

/** Whether a resolution names its bucket width rather than a bucket count. */
export function isFixedResolution(resolution: Resolution): resolution is FixedResolution {
  return typeof resolution === 'object' && 'interval' in resolution;
}

/**
 * A {@link Resolution}, or `'none'` — the explicit "no time-bucketing" choice.
 *
 * `'none'` is a first-class authored value (not the absence of one) so it can
 * be the resolved value of an expression and so an author can opt a query out
 * of bucketing where a default would otherwise apply. It maps to "leave the DB
 * context's `resolution` unset" — the same effect omitting `resolution` has on
 * a plain query, but stated rather than implied. Not every query position
 * accepts it: a timeseries query is defined by its buckets, so `'none'` is
 * rejected there.
 */
export type ResolutionOrNone = Resolution | 'none';

export const resolutionOrNoneSchema = ts.exact<ResolutionOrNone>()(
  ts.def('ResolutionOrNone', ts.oneOf([resolutionSchema, ts.string('none')])),
);

const BUCKET_COUNTS: Record<ResolutionLevel, number> = {
  low: 12,
  high: 64,
};

/** Whether a resolution is the bare level form rather than a clamped or fixed one. */
function isResolutionLevel(resolution: Resolution): resolution is ResolutionLevel {
  return typeof resolution === 'string';
}

/** The bucket-count level a leveled resolution targets, with any clamp stripped. */
function getResolutionLevel(resolution: LeveledResolution): ResolutionLevel {
  if (isResolutionLevel(resolution)) {
    return resolution;
  }
  return 'low' in resolution ? 'low' : 'high';
}

/** The bucket-width bounds a leveled resolution carries, if any. */
export function getResolutionClamp(resolution: LeveledResolution): ResolutionClamp | undefined {
  if (isResolutionLevel(resolution)) {
    return undefined;
  }
  return 'low' in resolution ? resolution.low : resolution.high;
}

/** Return the target number of buckets for the given leveled resolution. */
export function getBucketCount(resolution: LeveledResolution): number {
  return BUCKET_COUNTS[getResolutionLevel(resolution)];
}

/** Formats a time interval as a compact label, such as `{ value: 5, unit: 'minutes' }` as `5m`. */
export function formatTimeInterval({ value, unit }: TimeInterval): string {
  return `${value}${UNIT_TO_SUFFIX[unit]}`;
}

/**
 * A resolution as one flat label (`high`, `high[>=1m]`, `5m` for a fixed
 * width) — for telemetry attributes and other single-string sinks that can't
 * carry the object form.
 */
export function formatResolution(resolution: Resolution): string {
  if (isFixedResolution(resolution)) {
    return formatTimeInterval(resolution.interval);
  }
  const level = getResolutionLevel(resolution);
  const clamp = getResolutionClamp(resolution);
  if (!clamp) {
    return level;
  }
  const bounds = [
    ...(clamp.min_interval ? [`>=${formatTimeInterval(clamp.min_interval)}`] : []),
    ...(clamp.max_interval ? [`<=${formatTimeInterval(clamp.max_interval)}`] : []),
  ];
  return bounds.length > 0 ? `${level}[${bounds.join(',')}]` : level;
}

const TIME_INTERVAL_PATTERN = new RegExp(`^(-?\\d+)(${TIME_UNIT_SUFFIXES})$`);

/** Parses a formatted time interval; returns `undefined` for other text. */
export function parseTimeInterval(text: string): TimeInterval | undefined {
  const match = TIME_INTERVAL_PATTERN.exec(text);
  if (match === null) {
    return undefined;
  }
  return { value: Number(match[1]), unit: SUFFIX_TO_UNIT[match[2]!]! };
}

const LEVELED_RESOLUTION_PATTERN = /^(low|high)(?:\[([^\]]*)\])?$/;

/**
 * Parses a label produced by {@link formatResolution}. Returns `undefined`
 * when the label does not describe a resolution.
 */
export function parseResolution(label: string): Resolution | undefined {
  const interval = parseTimeInterval(label);
  if (interval !== undefined) {
    return { interval };
  }
  const match = LEVELED_RESOLUTION_PATTERN.exec(label);
  if (match === null) {
    return undefined;
  }
  const level = match[1] as ResolutionLevel;
  if (match[2] === undefined) {
    return level;
  }
  const clamp: ResolutionClamp = {};
  for (const bound of match[2].split(',')) {
    const width = parseTimeInterval(bound.slice(2));
    if (width === undefined) {
      return undefined;
    }
    if (bound.startsWith('>=')) {
      clamp.min_interval = width;
    } else if (bound.startsWith('<=')) {
      clamp.max_interval = width;
    } else {
      return undefined;
    }
  }
  return level === 'low' ? { low: clamp } : { high: clamp };
}
