import { describe, expect, test } from 'vitest';
import { formatTimeInterval } from '../resolution.ts';
import {
  carryComparison,
  comparisonOptions,
  parseComparison,
  resolveComparisonShift,
  withComparison,
} from './timerange_comparison.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

describe('comparisonOptions', () => {
  test('offers the offsets at least as long as the window', () => {
    const labels = (width: number) =>
      comparisonOptions({ start: 0, end: width }).map(formatTimeInterval);
    expect({
      '15m': labels(HOUR / 4),
      '1h': labels(HOUR),
      '4h': labels(4 * HOUR),
      '1d': labels(DAY),
      '7d': labels(7 * DAY),
      '30d': labels(30 * DAY),
      '90d': labels(90 * DAY),
    }).toEqual({
      '15m': ['-1h', '-1d', '-1w', '-1M'],
      '1h': ['-1h', '-1d', '-1w', '-1M'],
      '4h': ['-1d', '-1w', '-1M'],
      '1d': ['-1d', '-1w', '-1M'],
      '7d': ['-1w', '-1M'],
      '30d': ['-1M'],
      '90d': [],
    });
  });
});

describe('carryComparison', () => {
  const week = { value: -1, unit: 'weeks' } as const;

  test('keeps an available comparison', () => {
    expect(
      carryComparison({ start: 0, end: DAY }, { start: 0, end: HOUR, comparison: week }),
    ).toEqual({ start: 0, end: DAY, comparison: week });
  });

  test('replaces an unavailable comparison with the shortest available offset', () => {
    expect(
      carryComparison(
        { start: 0, end: 4 * HOUR },
        { start: 0, end: HOUR, comparison: { value: -1, unit: 'hours' } },
      ),
    ).toEqual({ start: 0, end: 4 * HOUR, comparison: { value: -1, unit: 'days' } });
  });

  test('removes the comparison when no offset is available', () => {
    expect(
      carryComparison({ start: 0, end: 90 * DAY }, { start: 0, end: HOUR, comparison: week }),
    ).toEqual({ start: 0, end: 90 * DAY });
  });

  test('keeps a comparison that next sets over the one of previous', () => {
    expect(
      carryComparison(
        { start: 0, end: HOUR, comparison: week },
        { start: 0, end: HOUR, comparison: { value: -1, unit: 'days' } },
      ),
    ).toEqual({ start: 0, end: HOUR, comparison: week });
  });
});

describe('parseComparison', () => {
  test('round-trips formatTimeInterval', () => {
    expect(
      ['-1h', '-1d', '-2w', '-1M', '3d'].map((value) =>
        formatTimeInterval(parseComparison(value)!),
      ),
    ).toEqual(['-1h', '-1d', '-2w', '-1M', '3d']);
  });

  test('rejects zero and malformed offsets', () => {
    expect(['0d', '-1x', 'now-1d', ''].map(parseComparison)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });
});

describe('withComparison', () => {
  test('sets, replaces, and removes the offset', () => {
    const day = { value: -1, unit: 'days' } as const;
    const week = { value: -1, unit: 'weeks' } as const;
    expect([
      withComparison({ start: 0, end: 1 }, day),
      withComparison({ start: 0, end: 1, comparison: day }, week),
      withComparison({ start: 0, end: 1, comparison: day }, undefined),
    ]).toEqual([
      { start: 0, end: 1, comparison: day },
      { start: 0, end: 1, comparison: week },
      { start: 0, end: 1 },
    ]);
  });
});

describe('resolveComparisonShift', () => {
  test('replaces previous_period with the comparison offset only when one is set', () => {
    const day = { value: -1, unit: 'days' } as const;
    const previous = { shift: 'previous_period' } as const;
    expect([
      resolveComparisonShift({ start: 0, end: 1, comparison: day }, previous),
      resolveComparisonShift({ start: 0, end: 1 }, previous),
      resolveComparisonShift({ start: 0, end: 1, comparison: day }, { expand: day }),
    ]).toEqual([{ shift: day }, previous, { expand: day }]);
  });
});
