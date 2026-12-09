import { describe, expect, it } from 'vitest';
import type { TimeBound, Timerange } from '@noemata/std/timerange/timerange_types.ts';
import { defaultQuickRanges, quickRangeGroups } from './timerange_quick_ranges.ts';
import {
  findActiveQuickRangeIndex,
  getVisibleQuickRangeOptions,
} from './timerange_quick_range_match.ts';

/** A relative range with the given bounds; `start`/`end` are irrelevant to matching. */
const relative = (from: TimeBound, to: TimeBound): Timerange => ({ start: 0, end: 0, from, to });

const labelAt = (label: string) => defaultQuickRanges.findIndex((range) => range.label === label);

describe('findActiveQuickRangeIndex', () => {
  it('matches a relative range to its preset by bounds', () => {
    expect(
      findActiveQuickRangeIndex(
        defaultQuickRanges,
        relative({ value: -15, unit: 'minutes' }, 'now'),
      ),
    ).toBe(labelAt('Last 15 minutes'));
  });

  it('matches a calendar preset (Today)', () => {
    expect(findActiveQuickRangeIndex(defaultQuickRanges, relative('now/d', 'now'))).toBe(
      labelAt('Today'),
    );
  });

  it('matches a bound the URL codec canonicalized into an interval', () => {
    // `now-7d` comes back from a URL as `{ value: -7, unit: 'days' }`; the two
    // forms resolve to one instant, which is what the match compares.
    expect(
      findActiveQuickRangeIndex(defaultQuickRanges, relative({ value: -7, unit: 'days' }, 'now')),
    ).toBe(labelAt('Last 7 days'));
  });

  it('returns -1 for an absolute range', () => {
    expect(findActiveQuickRangeIndex(defaultQuickRanges, { start: 0, end: 1_000 })).toBe(-1);
  });

  it('returns -1 when no preset matches', () => {
    expect(
      findActiveQuickRangeIndex(
        defaultQuickRanges,
        relative({ value: -3, unit: 'minutes' }, 'now'),
      ),
    ).toBe(-1);
  });
});

describe('getVisibleQuickRangeOptions', () => {
  // 15-minute window — only used to size the chrono guess.
  const currentRange: Timerange = { start: 0, end: 15 * 60_000 };

  it('lists every preset in group order when unfiltered', () => {
    const options = getVisibleQuickRangeOptions(quickRangeGroups, '', currentRange);
    expect(options.map((option) => option.label)).toEqual(
      defaultQuickRanges.map((range) => range.label),
    );
  });

  it('filters by label, case-insensitively', () => {
    const options = getVisibleQuickRangeOptions(quickRangeGroups, 'HOUR', currentRange);
    expect(options.map((option) => option.label)).toEqual([
      'Last 1 hour',
      'Last 4 hours',
      'Last 24 hours',
    ]);
  });

  it('puts the chrono-parsed date first, sized to the current window', () => {
    const options = getVisibleQuickRangeOptions(quickRangeGroups, 'May 30 2026', currentRange);
    expect(options).toHaveLength(1);
    expect(options[0].timerange.end - options[0].timerange.start).toBe(15 * 60_000);
  });

  it('returns nothing when neither a preset nor a date matches', () => {
    expect(getVisibleQuickRangeOptions(quickRangeGroups, 'zzz', currentRange)).toEqual([]);
  });
});
