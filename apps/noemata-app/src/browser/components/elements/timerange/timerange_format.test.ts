import { describe, expect, test } from 'vitest';
import type {
  AbsoluteTimerange,
  RelativeTimerange,
  TimeInterval,
} from '@noemata/std/timerange/timerange_types.ts';
import { formatComparisonOptionLabel, formatDate, formatTimerange } from './timerange_format.ts';

// `start` / `end` are irrelevant to label derivation (only `from` / `to`
// are matched), so they use a fixed arbitrary instant.
const START = 1_700_000_000_000;
const END = 1_700_000_900_000;

function relative(from: RelativeTimerange['from'], to: RelativeTimerange['to'], label?: string) {
  return { start: START, end: END, from, to, ...(label !== undefined && { label }) };
}

describe('formatTimerange', () => {
  test('uses an explicit label when present', () => {
    const range = relative({ value: -15, unit: 'minutes' }, 'now', 'Custom window');
    expect(formatTimerange(range)).toBe('Custom window');
  });

  test('derives the label from matching quick-range bounds', () => {
    const range = relative({ value: -15, unit: 'minutes' }, 'now');
    expect(formatTimerange(range)).toBe('Last 15 minutes');
  });

  test('matches ms-equivalent bounds across units (now-1d → Last 24 hours)', () => {
    const range = relative({ value: -1, unit: 'days' }, 'now');
    expect(formatTimerange(range)).toBe('Last 24 hours');
  });

  test('treats a zero-offset bound as equivalent to "now"', () => {
    const range = relative({ value: -7, unit: 'days' }, { value: 0, unit: 'minutes' });
    expect(formatTimerange(range)).toBe('Last 7 days');
  });

  test('falls back to formatted dates when no quick range matches', () => {
    const range = relative({ value: -42, unit: 'minutes' }, 'now');
    expect(formatTimerange(range)).toBe(`${formatDate(START)} — ${formatDate(END)}`);
  });

  test('formats an absolute range as start — end', () => {
    const range: AbsoluteTimerange = { start: START, end: END };
    expect(formatTimerange(range)).toBe(`${formatDate(START)} — ${formatDate(END)}`);
  });
});

describe('formatDate', () => {
  // Thirty minutes either side of midnight UTC. A host behind UTC reads the
  // first as December 31st and a host ahead of UTC reads the second as
  // January 2nd, so these pinned strings hold only for a UTC reading — and
  // being constants, they say the same thing on every host.
  test('renders the UTC wall clock, matching the axes the window is drawn on', () => {
    expect(formatDate(Date.UTC(2026, 0, 1, 0, 30))).toBe('Jan 1, 2026 00:30');
    expect(formatDate(Date.UTC(2026, 0, 1, 23, 30))).toBe('Jan 1, 2026 23:30');
  });

  test('takes a Date as readily as unix ms', () => {
    const instant = Date.UTC(2026, 0, 1, 0, 30);
    expect(formatDate(new Date(instant))).toBe(formatDate(instant));
  });
});

describe('formatComparisonOptionLabel', () => {
  test('names a single unit, a multiple, and a later window', () => {
    expect(
      [
        { value: -1, unit: 'weeks' },
        { value: -1, unit: 'months' },
        { value: -2, unit: 'days' },
        { value: 1, unit: 'hours' },
      ].map((offset) => formatComparisonOptionLabel(offset as TimeInterval)),
    ).toEqual(['Week before', 'Month before', '2 days before', 'Hour after']);
  });
});
