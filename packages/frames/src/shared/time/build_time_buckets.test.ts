import { describe, expect, test } from 'vitest';
import { UnsupportedTimezoneError } from '@noemata/std/timerange/timerange_errors.ts';
import { buildTimeBuckets } from './build_time_buckets.ts';

const utc = (s: string): number => new Date(`${s}Z`).getTime();

const iso = (buckets: Float64Array): string[] =>
  Array.from(buckets, (ms) => new Date(ms).toISOString());

describe('buildTimeBuckets', () => {
  test('empty range yields no buckets', () => {
    const buckets = buildTimeBuckets({
      start: utc('2026-01-01T00:00:00'),
      end: utc('2026-01-01T00:00:00'),
      interval: { value: 1, unit: 'minutes' },
      timezone: 'UTC',
    });
    expect(buckets).toEqual(new Float64Array());
  });

  test('inverted range yields no buckets', () => {
    const buckets = buildTimeBuckets({
      start: utc('2026-01-01T01:00:00'),
      end: utc('2026-01-01T00:00:00'),
      interval: { value: 1, unit: 'minutes' },
      timezone: 'UTC',
    });
    expect(buckets).toEqual(new Float64Array());
  });

  test('returns epoch milliseconds in a Float64Array', () => {
    const buckets = buildTimeBuckets({
      start: utc('2026-01-01T00:00:00'),
      end: utc('2026-01-01T00:03:00'),
      interval: { value: 1, unit: 'minutes' },
      timezone: 'UTC',
    });
    expect(buckets).toEqual(
      Float64Array.of(
        utc('2026-01-01T00:00:00'),
        utc('2026-01-01T00:01:00'),
        utc('2026-01-01T00:02:00'),
      ),
    );
  });

  test('snaps non-aligned start down (5 minute buckets)', () => {
    const buckets = buildTimeBuckets({
      start: utc('2026-01-01T00:02:37.500'),
      end: utc('2026-01-01T00:17:00'),
      interval: { value: 5, unit: 'minutes' },
      timezone: 'UTC',
    });
    expect(iso(buckets)).toEqual([
      '2026-01-01T00:00:00.000Z',
      '2026-01-01T00:05:00.000Z',
      '2026-01-01T00:10:00.000Z',
      '2026-01-01T00:15:00.000Z',
    ]);
  });

  test('half-open on end: exclusive when end is on a boundary', () => {
    const buckets = buildTimeBuckets({
      start: utc('2026-01-01T00:00:00'),
      end: utc('2026-01-01T00:15:00'),
      interval: { value: 5, unit: 'minutes' },
      timezone: 'UTC',
    });
    expect(iso(buckets)).toEqual([
      '2026-01-01T00:00:00.000Z',
      '2026-01-01T00:05:00.000Z',
      '2026-01-01T00:10:00.000Z',
    ]);
  });

  test('half-open on end: includes last bucket when end is one ms past boundary', () => {
    const buckets = buildTimeBuckets({
      start: utc('2026-01-01T00:00:00'),
      end: utc('2026-01-01T00:15:00.001'),
      interval: { value: 5, unit: 'minutes' },
      timezone: 'UTC',
    });
    expect(buckets).toHaveLength(4);
    expect(new Date(buckets[3]).toISOString()).toBe('2026-01-01T00:15:00.000Z');
  });

  test('days align to UTC midnight', () => {
    const buckets = buildTimeBuckets({
      start: utc('2026-05-14T13:30:00'),
      end: utc('2026-05-17T05:00:00'),
      interval: { value: 1, unit: 'days' },
      timezone: 'UTC',
    });
    expect(iso(buckets)).toEqual([
      '2026-05-14T00:00:00.000Z',
      '2026-05-15T00:00:00.000Z',
      '2026-05-16T00:00:00.000Z',
      '2026-05-17T00:00:00.000Z',
    ]);
  });

  test('weeks align to ISO Monday', () => {
    // 2026-05-14 is a Thursday; the containing ISO week starts Monday 2026-05-11.
    const buckets = buildTimeBuckets({
      start: utc('2026-05-14T00:00:00'),
      end: utc('2026-06-01T00:00:00'),
      interval: { value: 1, unit: 'weeks' },
      timezone: 'UTC',
    });
    expect(iso(buckets)).toEqual([
      '2026-05-11T00:00:00.000Z',
      '2026-05-18T00:00:00.000Z',
      '2026-05-25T00:00:00.000Z',
    ]);
  });

  test('months align to calendar month-start (non-uniform ms strides)', () => {
    const buckets = buildTimeBuckets({
      start: utc('2026-01-15T10:00:00'),
      end: utc('2026-05-01T00:00:00'),
      interval: { value: 1, unit: 'months' },
      timezone: 'UTC',
    });
    expect(iso(buckets)).toEqual([
      '2026-01-01T00:00:00.000Z',
      '2026-02-01T00:00:00.000Z',
      '2026-03-01T00:00:00.000Z',
      '2026-04-01T00:00:00.000Z',
    ]);
  });

  test('2-day stride continues across a month end', () => {
    const buckets = buildTimeBuckets({
      start: utc('2026-01-29T00:00:00'),
      end: utc('2026-02-04T00:00:00'),
      interval: { value: 2, unit: 'days' },
      timezone: 'UTC',
    });
    expect(iso(buckets)).toEqual([
      '2026-01-29T00:00:00.000Z',
      '2026-01-31T00:00:00.000Z',
      '2026-02-02T00:00:00.000Z',
    ]);
  });

  test('3-month stride aligns to quarter-of-year boundaries', () => {
    const buckets = buildTimeBuckets({
      start: utc('2026-02-01T00:00:00'),
      end: utc('2027-02-01T00:00:00'),
      interval: { value: 3, unit: 'months' },
      timezone: 'UTC',
    });
    expect(iso(buckets)).toEqual([
      '2026-01-01T00:00:00.000Z',
      '2026-04-01T00:00:00.000Z',
      '2026-07-01T00:00:00.000Z',
      '2026-10-01T00:00:00.000Z',
      '2027-01-01T00:00:00.000Z',
    ]);
  });

  test('years align to calendar year-start (accounts for leap year)', () => {
    // Span includes a leap year (2024). Year boundaries are calendar-aligned.
    const buckets = buildTimeBuckets({
      start: utc('2023-06-15T00:00:00'),
      end: utc('2026-01-01T00:00:00'),
      interval: { value: 1, unit: 'years' },
      timezone: 'UTC',
    });
    expect(iso(buckets)).toEqual([
      '2023-01-01T00:00:00.000Z',
      '2024-01-01T00:00:00.000Z',
      '2025-01-01T00:00:00.000Z',
    ]);
  });

  test('rejects non-UTC timezone', () => {
    expect(() =>
      buildTimeBuckets({
        start: 0,
        end: 1000,
        interval: { value: 1, unit: 'seconds' },
        timezone: 'Europe/Amsterdam' as never,
      }),
    ).toThrow(UnsupportedTimezoneError);
  });

  test('rejects non-positive interval value', () => {
    expect(() =>
      buildTimeBuckets({
        start: 0,
        end: 1000,
        interval: { value: 0, unit: 'seconds' },
        timezone: 'UTC',
      }),
    ).toThrow(/positive integer/);
  });

  test('sub-second interval (250ms) snaps to epoch-anchored quarter-seconds', () => {
    const buckets = buildTimeBuckets({
      start: utc('2026-01-01T00:00:00.300'),
      end: utc('2026-01-01T00:00:01.100'),
      interval: { value: 250, unit: 'milliseconds' },
      timezone: 'UTC',
    });
    expect(iso(buckets)).toEqual([
      '2026-01-01T00:00:00.250Z',
      '2026-01-01T00:00:00.500Z',
      '2026-01-01T00:00:00.750Z',
      '2026-01-01T00:00:01.000Z',
    ]);
  });
});
