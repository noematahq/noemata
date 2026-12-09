import type { InstalledRollup } from '@noemata/db/resources/installed_resources.ts';
import type { RollupEdges, RollupRefusalCode } from '@noemata/db/resources/resource_use.ts';
import type { TimeInterval } from '@noemata/std/timerange/timerange_types.ts';
import { grainDivides, oldestKeptBucket } from './rollup_grain.ts';

/** The installed state of a rollup variant that the route choice reads. */
export type RouteCandidate = Pick<
  InstalledRollup,
  'table' | 'name' | 'grainMs' | 'ready' | 'retired' | 'covered' | 'retentionMs'
>;

/** A level's window: a half-open range of epoch milliseconds. */
export interface RollupWindow {
  readonly start: number;
  readonly end: number;
}

/**
 * The bounds of a rollup read in epoch milliseconds: the level's window and
 * the whole buckets inside it. A route choice writes them, so one object
 * serves every execution of a statement.
 */
export class RollupRouteBounds {
  windowStart = 0;
  windowEnd = 0;
  coveredStart = 0;
  coveredEnd = 0;

  /** Which ends of the window fall inside a bucket and read raw rows. */
  get edges(): RollupEdges {
    return EDGES[edgeIndex(this)]!;
  }
}

const EDGES: readonly RollupEdges[] = ['none', 'start', 'end', 'both'];

/** The index of the edge shape of `bounds` in {@link EDGES}. */
export function edgeIndex(bounds: RollupRouteBounds): number {
  return (
    (bounds.coveredStart > bounds.windowStart ? 1 : 0) +
    (bounds.coveredEnd < bounds.windowEnd ? 2 : 0)
  );
}

/** The edge shape of an index of {@link edgeIndex}. */
export function edgesOfIndex(index: number): RollupEdges {
  return EDGES[index]!;
}

/**
 * The outcome of {@link rollupEligibility}: {@link ELIGIBLE}, or the index
 * of the refusal code in {@link ELIGIBILITY_CODES}.
 */
export type EligibilityCode = number;

export const ELIGIBLE: EligibilityCode = -1;

/** The refusal codes of {@link rollupEligibility}, in the order it checks them. */
const ELIGIBILITY_CODES = [
  'not_ready',
  'retired',
  'grain',
  'no_window',
  'window_edges',
  'not_covered',
] as const satisfies readonly RollupRefusalCode[];

const NOT_READY = 0;
const RETIRED = 1;
const GRAIN = 2;
const NO_WINDOW = 3;
const WINDOW_EDGES = 4;
const NOT_COVERED = 5;

/**
 * Checks whether `rollup` is ready and not retired, whether its grain divides
 * the level's bucket `interval`, whether `window` holds a whole bucket, and
 * whether the rollup holds the whole buckets of the window at `nowMs` after
 * its retention. Writes the window and its whole buckets into `bounds`, and
 * allocates nothing. {@link eligibilityReason} explains a refusal.
 */
export function rollupEligibility(
  rollup: RouteCandidate,
  window: RollupWindow | null,
  interval: TimeInterval | null,
  nowMs: number,
  bounds: RollupRouteBounds,
): EligibilityCode {
  if (!rollup.ready) {
    return NOT_READY;
  }
  if (rollup.retired) {
    return RETIRED;
  }
  const { grainMs } = rollup;
  if (interval !== null && !grainDivides(grainMs, interval)) {
    return GRAIN;
  }
  if (window === null) {
    return NO_WINDOW;
  }
  const start = Math.ceil(window.start / grainMs) * grainMs;
  const end = Math.floor(window.end / grainMs) * grainMs;
  bounds.windowStart = window.start;
  bounds.windowEnd = window.end;
  bounds.coveredStart = start;
  bounds.coveredEnd = end;
  if (start >= end) {
    return WINDOW_EDGES;
  }
  const { covered } = rollup;
  if (
    covered === null ||
    Math.max(covered.fromMs, oldestKeptBucket(rollup.retentionMs, grainMs, nowMs)) > start ||
    covered.toMs < end
  ) {
    return NOT_COVERED;
  }
  return ELIGIBLE;
}

/**
 * The refusal code of `code`, an outcome of {@link rollupEligibility} other
 * than {@link ELIGIBLE}.
 */
export function eligibilityRefusalCode(code: EligibilityCode): RollupRefusalCode {
  return ELIGIBILITY_CODES[code]!;
}

/**
 * Explains the refusal `code` that {@link rollupEligibility} returned for
 * `rollup` with the same arguments.
 */
export function eligibilityReason(
  code: EligibilityCode,
  rollup: RouteCandidate,
  window: RollupWindow | null,
  interval: TimeInterval | null,
  nowMs: number,
): string {
  switch (code) {
    case NOT_READY:
      return `rollup ${rollup.table} is not ready`;
    case RETIRED:
      return `rollup ${rollup.table} is retired`;
    case GRAIN:
      return (
        `grain ${durationLabel(rollup.grainMs)} does not divide the ` +
        `${interval!.value} ${interval!.unit} bucket`
      );
    case NO_WINDOW:
      return `rollup ${rollup.table} has a bounded range, but the level has no window`;
    case WINDOW_EDGES:
      return (
        `the window ${isoRange(window!.start, window!.end)} holds no whole ` +
        `${durationLabel(rollup.grainMs)} bucket`
      );
    case NOT_COVERED: {
      const { covered } = rollup;
      if (covered === null) {
        return `rollup ${rollup.table} holds no rows yet`;
      }
      const fromMs = Math.max(
        covered.fromMs,
        oldestKeptBucket(rollup.retentionMs, rollup.grainMs, nowMs),
      );
      return (
        `rollup ${rollup.table} holds ${isoRange(fromMs, covered.toMs)}, ` +
        `which does not include the window ${isoRange(window!.start, window!.end)}`
      );
    }
    default:
      throw new RangeError(`${code} is not a refusal of rollupEligibility`);
  }
}

/**
 * Explains that the window of `bounds` does not start and end on whole
 * buckets of `grainMs`: names the window and how much of its start and end
 * fall inside a bucket. Requires `bounds` to have an edge.
 */
export function edgeReason(bounds: RollupRouteBounds, grainMs: number): string {
  const edges: string[] = [];
  if (bounds.coveredStart > bounds.windowStart) {
    edges.push(`the first ${shortDuration(bounds.coveredStart - bounds.windowStart)}`);
  }
  if (bounds.coveredEnd < bounds.windowEnd) {
    edges.push(`the last ${shortDuration(bounds.windowEnd - bounds.coveredEnd)}`);
  }
  return (
    `the window ${isoRange(bounds.windowStart, bounds.windowEnd)} does not align to whole ` +
    `${durationLabel(grainMs)} buckets: ${edges.join(' and ')} of it ` +
    `${edges.length === 1 ? 'falls' : 'fall'} inside a bucket`
  );
}

/** Formats an epoch-millisecond time as ISO 8601 without milliseconds when it has none. */
function iso(ms: number): string {
  return new Date(ms).toISOString().replace('.000Z', 'Z');
}

/** Formats a range with an open end shown as `on`. */
function isoRange(start: number, end: number): string {
  return Number.isFinite(end) ? `${iso(start)} to ${iso(end)}` : `${iso(start)} on`;
}

const UNITS: readonly [number, string, string][] = [
  [86_400_000, 'd', 'day'],
  [3_600_000, 'h', 'hour'],
  [60_000, 'm', 'minute'],
  [1000, 's', 'second'],
];

/** The largest unit that divides `ms` a whole number of times, with that count. */
function wholeUnit(ms: number): { count: number; suffix: string; name: string } {
  const unit = UNITS.find(([size]) => ms % size === 0 && ms >= size);
  return unit === undefined
    ? { count: ms, suffix: 'ms', name: 'ms' }
    : { count: ms / unit[0], suffix: unit[1], name: unit[2] };
}

/** Formats a duration in the largest whole unit that divides it, such as `1 hour` or `15 minutes`. */
export function durationLabel(ms: number): string {
  const { count, name } = wholeUnit(ms);
  return `${count} ${count === 1 ? name : `${name}s`}`;
}

/** Formats a duration in the largest whole unit that divides it, such as `90s` or `3m`. */
function shortDuration(ms: number): string {
  const { count, suffix } = wholeUnit(ms);
  return `${count}${suffix}`;
}
