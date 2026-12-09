import { parseTimeInterval } from '../resolution.ts';
import type {
  AbsoluteTimerange,
  TimeInterval,
  Timerange,
  TimerangeTransform,
} from './timerange_types.ts';
import { intervalToMs } from './timerange_utils.ts';

/** The comparison offsets the time picker offers, shortest first. */
const COMPARISON_OFFSETS: readonly TimeInterval[] = [
  { value: -1, unit: 'hours' },
  { value: -1, unit: 'days' },
  { value: -1, unit: 'weeks' },
  { value: -1, unit: 'months' },
];

/** The width of `timerange` in milliseconds. */
function widthMs(timerange: AbsoluteTimerange): number {
  return timerange.end - timerange.start;
}

/**
 * Whether `offset` moves `timerange` to a window that doesn't overlap it: the
 * offset is at least as long as the window.
 */
function isComparisonAvailable(offset: TimeInterval, timerange: AbsoluteTimerange): boolean {
  return Math.abs(intervalToMs(offset)) >= widthMs(timerange);
}

/** The {@link COMPARISON_OFFSETS} available for `timerange`. */
export function comparisonOptions(timerange: AbsoluteTimerange): TimeInterval[] {
  return COMPARISON_OFFSETS.filter((offset) => isComparisonAvailable(offset, timerange));
}

/** Returns `timerange` with `comparison` as its offset, or without an offset when it is `undefined`. */
export function withComparison<T extends AbsoluteTimerange>(
  timerange: T,
  comparison: TimeInterval | undefined,
): T {
  const { comparison: _comparison, ...window } = timerange;
  return (comparison === undefined ? window : { ...window, comparison }) as T;
}

/**
 * Returns `next` with its comparison matched to its width. The comparison is
 * the one `next` sets, else the one of `previous`. It is kept while it is
 * available for `next`. Otherwise it is replaced by the shortest available
 * {@link COMPARISON_OFFSETS} entry, or removed when no entry is available.
 * Without a comparison on either, `next` is returned without one.
 */
export function carryComparison<T extends Timerange>(next: T, previous: Timerange | undefined): T {
  const comparison = next.comparison ?? previous?.comparison;
  if (comparison === undefined) {
    return next;
  }
  return withComparison(
    next,
    isComparisonAvailable(comparison, next) ? comparison : comparisonOptions(next)[0],
  );
}

/** Whether a resolved `timerange.transform` moves the window by the comparison offset. */
export function shiftsByComparison(transform: unknown): boolean {
  return (
    typeof transform === 'object' &&
    transform !== null &&
    'shift' in transform &&
    transform.shift === 'previous_period'
  );
}

/**
 * `transform` with a `previous_period` shift replaced by the `comparison` of
 * `timerange`, so the result moves the window the same way without reading the
 * comparison. Other transforms, and a `previous_period` shift without a
 * comparison, are returned unchanged.
 */
export function resolveComparisonShift(
  timerange: AbsoluteTimerange | undefined,
  transform: TimerangeTransform,
): TimerangeTransform {
  const comparison = timerange?.comparison;
  return shiftsByComparison(transform) && comparison !== undefined
    ? { shift: comparison }
    : transform;
}

/** Parses a comparison offset written by `formatTimeInterval` (`-1w`); a zero offset is `undefined`. */
export function parseComparison(text: string): TimeInterval | undefined {
  const offset = parseTimeInterval(text);
  return offset === undefined || offset.value === 0 ? undefined : offset;
}
