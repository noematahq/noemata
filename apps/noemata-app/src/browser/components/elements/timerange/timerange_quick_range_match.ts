import type {
  RelativeTimerange,
  TimeBound,
  Timerange,
} from '@noemata/std/timerange/timerange_types.ts';
import {
  isRelativeTimerange,
  resolveRelativeTimerange,
  resolveTimeBound,
} from '@noemata/std/timerange/timerange_utils.ts';
import { DEFAULT_DATE_PATTERN } from '@noemata/format/format.ts';
import type { QuickRangeGroup } from './timerange_quick_ranges.ts';
import { parseTimeInput } from './timerange_parse.ts';
import { formatDate } from './timerange_format.ts';

/** A selectable quick-range entry (a preset, or the chrono-parsed date guess). */
export interface QuickRangeOption {
  label: string;
  timerange: Timerange;
}

/** Millisecond offset of a bound from `now` — the unit-agnostic identity used to match ranges. */
function boundOffsetMs(bound: TimeBound, nowMs: number): number {
  return resolveTimeBound(bound, nowMs) - nowMs;
}

/** A quick range as the window it selects, keeping the bounds it was authored with. */
export function toRelativeTimerange(range: {
  from: TimeBound;
  to: TimeBound;
  label: string;
}): RelativeTimerange {
  return { ...resolveRelativeTimerange(range.from, range.to), label: range.label };
}

/**
 * Index (within `quickRanges`) of the preset matching `range` by its relative
 * bounds, or -1 when the range is absolute or matches no preset. Bounds are
 * compared by the millisecond offset they resolve to against one `now`, so
 * forms that name the same instant match (`now-1d` ↔ "Last 24 hours", and a
 * `now-7d` the URL codec canonicalized into `{ value: -7, unit: 'days' }`).
 */
export function findActiveQuickRangeIndex(
  quickRanges: ReadonlyArray<{ from: TimeBound; to: TimeBound }>,
  range: Timerange,
): number {
  if (!isRelativeTimerange(range)) {
    return -1;
  }
  const nowMs = Date.now();
  const fromOffset = boundOffsetMs(range.from, nowMs);
  const toOffset = boundOffsetMs(range.to, nowMs);
  return quickRanges.findIndex(
    (qr) =>
      boundOffsetMs(qr.from, nowMs) === fromOffset && boundOffsetMs(qr.to, nowMs) === toOffset,
  );
}

/**
 * The flat, ordered list of selectable options for the current filter text —
 * the chrono-parsed date (when the text is a date) first, then the quick ranges
 * whose label matches, in group order. This is the index space the picker's
 * keyboard navigation moves through, and it matches the quick-range list's
 * render order exactly so the highlighted row is always the one Enter selects.
 */
export function getVisibleQuickRangeOptions(
  groups: QuickRangeGroup[],
  filterText: string,
  currentRange: Timerange,
  dateFormat: string = DEFAULT_DATE_PATTERN,
): QuickRangeOption[] {
  const trimmed = filterText.trim().toLowerCase();
  const options: QuickRangeOption[] = [];

  if (trimmed) {
    const parsed = parseTimeInput(filterText);
    if (parsed) {
      const startMs = parsed.getTime();
      const endMs = startMs + (currentRange.end - currentRange.start);
      options.push({
        label: `${formatDate(startMs, dateFormat)} — ${formatDate(endMs, dateFormat)}`,
        timerange: { start: startMs, end: endMs },
      });
    }
  }

  for (const group of groups) {
    for (const range of group.ranges) {
      if (trimmed && !range.label.toLowerCase().includes(trimmed)) {
        continue;
      }
      options.push({ label: range.label, timerange: toRelativeTimerange(range) });
    }
  }

  return options;
}
