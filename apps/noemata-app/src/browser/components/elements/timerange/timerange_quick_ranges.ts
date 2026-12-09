import type { TimeBound } from '@noemata/std/timerange/timerange_types.ts';

export interface QuickRange {
  label: string;
  from: TimeBound;
  to: TimeBound;
}

/** A titled section of quick ranges (e.g. relative vs calendar-aligned). */
export interface QuickRangeGroup {
  label: string;
  ranges: QuickRange[];
}

/**
 * Quick ranges split into two kinds:
 *
 * - **Relative** — a rolling window whose upper bound tracks "now" (`to: 'now'`),
 *   e.g. "Last 24 hours". These go stale as time advances (see the refresh
 *   control).
 * - **Calendar** — a window whose lower bound snaps to the start of a calendar
 *   unit (day/week/month), e.g. "Today".
 *
 * Every bound is written in the date-math grammar `@noemata/std`'s
 * `resolveTimeBound` reads, rather than as a `{ value, unit }` offset, because
 * that grammar is the only form that carries its rounding. The picker, the URL
 * the window is restored from, and the refresh button all resolve these same
 * strings through the same resolver, so a calendar range means one thing
 * wherever it is read — and `/d`, `/w`, `/M` snap in UTC, on the ISO week, like
 * the buckets a chart draws.
 *
 * The three current-period ranges end at `now` rather than at the period's end.
 * A window running to the end of the current day would draw its remaining hours
 * empty, and the grammar's month term is a fixed 30-day multiple, so a
 * next-month-start bound (`now+1M/M`) lands on March 1st when resolved on
 * January 31st. "Yesterday" is a complete day: both its bounds round.
 */
export const quickRangeGroups: QuickRangeGroup[] = [
  {
    label: 'Relative',
    ranges: [
      { label: 'Last 15 minutes', from: 'now-15m', to: 'now' },
      { label: 'Last 1 hour', from: 'now-1h', to: 'now' },
      { label: 'Last 4 hours', from: 'now-4h', to: 'now' },
      { label: 'Last 24 hours', from: 'now-24h', to: 'now' },
      { label: 'Last 7 days', from: 'now-7d', to: 'now' },
      { label: 'Last 30 days', from: 'now-30d', to: 'now' },
    ],
  },
  {
    label: 'Calendar',
    ranges: [
      { label: 'Today', from: 'now/d', to: 'now' },
      { label: 'Yesterday', from: 'now-1d/d', to: 'now/d' },
      { label: 'This week', from: 'now/w', to: 'now' },
      { label: 'This month', from: 'now/M', to: 'now' },
    ],
  },
];

/**
 * Flat list of every quick range, in group order. Used where grouping is
 * irrelevant — matching a resolved range back to its label, and resolving what
 * Enter selects in the picker's type-ahead.
 */
export const defaultQuickRanges: QuickRange[] = quickRangeGroups.flatMap((group) => group.ranges);
