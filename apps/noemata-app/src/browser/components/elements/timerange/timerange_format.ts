import type {
  RelativeTimerange,
  TimeBound,
  TimeInterval,
  Timerange,
} from '@noemata/std/timerange/timerange_types.ts';
import { isRelativeTimerange, resolveTimeBound } from '@noemata/std/timerange/timerange_utils.ts';
import { DEFAULT_DATE_PATTERN } from '@noemata/format/format.ts';
import { getDateFormatter } from '@noemata/format/format_utils.ts';
import { defaultQuickRanges } from './timerange_quick_ranges.ts';

/** Millisecond offset from "now" for a bound (`now` → 0). */
function boundToMs(bound: TimeBound, now: number): number {
  return resolveTimeBound(bound, now) - now;
}

function timeBoundsEqual(a: TimeBound, b: TimeBound): boolean {
  const now = Date.now();
  return boundToMs(a, now) === boundToMs(b, now);
}

/**
 * Derives a quick-range label by matching a relative range's `from` / `to`
 * bounds against the known quick ranges. Used so the short label survives a
 * URL round-trip (which only persists the bounds, not the label).
 *
 * Bounds are compared by their millisecond offset from "now" rather than by
 * unit, so equivalent expressions match (e.g. `now-1d` ↔ "Last 24 hours").
 */
function findQuickRangeLabel(timerange: RelativeTimerange): string | undefined {
  const match = defaultQuickRanges.find(
    (range) =>
      timeBoundsEqual(range.from, timerange.from) && timeBoundsEqual(range.to, timerange.to),
  );
  return match?.label;
}

/**
 * Formats a date (Date object or unix ms) using the given `date-fns` pattern.
 * Goes through {@link getDateFormatter}, so the picker's label reads in the
 * same timezone as every other date in the product.
 */
export function formatDate(date: Date | number, fmt: string = DEFAULT_DATE_PATTERN): string {
  return getDateFormatter({ absolute: fmt })(typeof date === 'number' ? date : date.getTime());
}

/**
 * Formats a `Timerange` for display.
 *
 * - Relative ranges with a `label` use the label directly (e.g. "Today", "Last 15 minutes").
 * - Absolute ranges show formatted start — end.
 */
export function formatTimerange(timerange: Timerange, fmt: string = DEFAULT_DATE_PATTERN): string {
  if (isRelativeTimerange(timerange)) {
    const label = timerange.label ?? findQuickRangeLabel(timerange);
    if (label) {
      return label;
    }
  }

  return `${formatDate(timerange.start, fmt)} — ${formatDate(timerange.end, fmt)}`;
}

/**
 * Formats a comparison offset as `Day before`, `2 weeks before`, or a label
 * ending in `after` for a later window.
 */
export function formatComparisonOptionLabel(offset: TimeInterval): string {
  const amount = Math.abs(offset.value);
  const direction = offset.value < 0 ? 'before' : 'after';
  if (amount !== 1) {
    return `${amount} ${offset.unit} ${direction}`;
  }
  const singular = offset.unit.slice(0, -1);
  return `${singular.charAt(0).toUpperCase()}${singular.slice(1)} ${direction}`;
}
