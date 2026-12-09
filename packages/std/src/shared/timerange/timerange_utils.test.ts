import { describe, expect, it } from 'vitest';
import type { Resolution } from '../resolution.ts';
import type { TimeBound, Timerange, TimeUnit } from './timerange_types.ts';
import { UNIT_TO_SUFFIX } from './timerange_types.ts';
import { InvalidTimeBoundError } from './timerange_errors.ts';
import {
  STALE_TIMERANGE_THRESHOLD_MS,
  bucketIntervalFrom,
  getBucketSize,
  isNowBound,
  isTimerangeStale,
  resolveTimeBound,
  tracksNow,
} from './timerange_utils.ts';

describe('resolveTimeBound', () => {
  // 2026-06-22T15:30:45.500Z — a Monday.
  const now = Date.UTC(2026, 5, 22, 15, 30, 45, 500);
  const iso = (ms: number) => new Date(ms).toISOString();

  it('resolves "now" to now', () => {
    expect(resolveTimeBound('now', now)).toBe(now);
  });

  it('resolves a TimeInterval offset', () => {
    expect(resolveTimeBound({ value: -15, unit: 'minutes' }, now)).toBe(now - 15 * 60_000);
  });

  describe('date math', () => {
    const cases: Array<[string, string]> = [
      ['now-2d', '2026-06-20T15:30:45.500Z'],
      ['now+1h', '2026-06-22T16:30:45.500Z'],
      ['now-1d-12h', '2026-06-21T03:30:45.500Z'],
      ['now-500ms', '2026-06-22T15:30:45.000Z'],
    ];

    it.each(cases)('resolves %s', (expr, expected) => {
      expect(iso(resolveTimeBound(expr, now))).toBe(expected);
    });

    describe('rounding (/unit) snaps to the start of the unit in UTC', () => {
      const rounding: Array<[string, string]> = [
        ['now/d', '2026-06-22T00:00:00.000Z'],
        ['now-1d/d', '2026-06-21T00:00:00.000Z'],
        ['now/h', '2026-06-22T15:00:00.000Z'],
        ['now/m', '2026-06-22T15:30:00.000Z'],
        ['now/w', '2026-06-22T00:00:00.000Z'], // Monday — start of ISO week
        ['now/M', '2026-06-01T00:00:00.000Z'],
        ['now/y', '2026-01-01T00:00:00.000Z'],
      ];

      it.each(rounding)('resolves %s', (expr, expected) => {
        expect(iso(resolveTimeBound(expr, now))).toBe(expected);
      });
    });
  });

  describe('ISO timestamps', () => {
    it('resolves an absolute ISO timestamp independent of now', () => {
      expect(resolveTimeBound('2026-05-30T00:00:00Z', now)).toBe(
        Date.parse('2026-05-30T00:00:00Z'),
      );
    });

    it('resolves a date-only string as UTC midnight', () => {
      expect(resolveTimeBound('2026-05-30', now)).toBe(Date.parse('2026-05-30T00:00:00Z'));
    });

    it('normalizes a timezone-less datetime to UTC (not local time)', () => {
      // Independent of the runtime timezone — `T`/space separators both apply.
      expect(resolveTimeBound('2026-05-30T12:30', now)).toBe(Date.parse('2026-05-30T12:30:00Z'));
      expect(resolveTimeBound('2026-05-30 12:30', now)).toBe(Date.parse('2026-05-30T12:30:00Z'));
    });

    it('respects an explicit timezone offset', () => {
      expect(resolveTimeBound('2026-05-30T12:30+02:00', now)).toBe(
        Date.parse('2026-05-30T12:30:00+02:00'),
      );
    });

    it('throws InvalidTimeBoundError on an unparseable string', () => {
      expect(() => resolveTimeBound('not-a-date', now)).toThrow(InvalidTimeBoundError);
    });
  });
});

describe('isNowBound', () => {
  // Deliberately off every unit boundary so a rounding bound (`now/d`) resolves
  // away from `now` rather than coinciding with it.
  const now = Date.UTC(2026, 5, 22, 15, 30, 45, 500);

  it('treats "now" and a zero offset as now', () => {
    expect(isNowBound('now', now)).toBe(true);
    expect(isNowBound({ value: 0, unit: 'minutes' }, now)).toBe(true);
  });

  it('excludes non-zero offsets, rounding, and absolute timestamps', () => {
    expect(isNowBound({ value: -15, unit: 'minutes' }, now)).toBe(false);
    expect(isNowBound({ value: 1, unit: 'days' }, now)).toBe(false);
    expect(isNowBound('now/d', now)).toBe(false);
    expect(isNowBound('2026-05-30T00:00:00Z', now)).toBe(false);
  });
});

describe('tracksNow / isTimerangeStale', () => {
  const now = Date.UTC(2026, 5, 22, 15, 30, 45, 500);
  const relative = (to: TimeBound, end: number): Timerange => ({
    start: now - 15 * 60_000,
    end,
    from: { value: -15, unit: 'minutes' },
    to,
  });

  it('tracks now only for relative ranges whose upper bound is now', () => {
    expect(tracksNow(relative('now', now), now)).toBe(true);
    expect(tracksNow(relative({ value: 1, unit: 'days' }, now), now)).toBe(false);
    // Absolute ranges never track now.
    expect(tracksNow({ start: now - 60_000, end: now }, now)).toBe(false);
  });

  it('is stale once the frozen end falls more than the threshold behind now', () => {
    const freshEnd = now - STALE_TIMERANGE_THRESHOLD_MS + 1_000; // 59s behind → fresh
    const staleEnd = now - STALE_TIMERANGE_THRESHOLD_MS - 1_000; // 61s behind → stale
    expect(isTimerangeStale(relative('now', freshEnd), now)).toBe(false);
    expect(isTimerangeStale(relative('now', staleEnd), now)).toBe(true);
  });

  it('never marks a non-now-tracking range stale, however old its end', () => {
    const ancientEnd = now - 24 * 60 * 60_000;
    expect(isTimerangeStale(relative({ value: 1, unit: 'days' }, ancientEnd), now)).toBe(false);
    expect(isTimerangeStale({ start: now - 60_000, end: ancientEnd }, now)).toBe(false);
  });
});

describe('bucketIntervalFrom', () => {
  const timerange = { start: 0, end: 60 * 60_000 };
  const interval = { value: 5, unit: 'minutes' as const };

  it('returns the width the context carries', () => {
    expect(bucketIntervalFrom({ timerange, resolution: 'low', interval })).toBe(interval);
  });

  it('reports no width for a context that describes no bucketed query', () => {
    expect(bucketIntervalFrom({ timerange })).toBeUndefined();
    expect(bucketIntervalFrom({ resolution: 'low' })).toBeUndefined();
    expect(bucketIntervalFrom({})).toBeUndefined();
  });

  it('throws for a bucketed context that names no width', () => {
    // Deriving a replacement here would answer with a width the SQL may never
    // have used, which is what carrying one derivation exists to prevent.
    expect(() => bucketIntervalFrom({ timerange, resolution: 'low' })).toThrow(
      /must carry the `interval`/,
    );
  });
});

describe('getBucketSize', () => {
  const MINUTE = 60_000;
  const HOUR = 60 * MINUTE;

  /** Compact `1m` / `30s` form, so the expectation tables stay scannable. */
  const width = (windowMs: number, resolution: Resolution): string => {
    const interval = getBucketSize(0, windowMs, resolution);
    return `${interval.value}${UNIT_TO_SUFFIX[interval.unit]}`;
  };

  const minInterval = (value: number, unit: TimeUnit): Resolution => ({
    high: { min_interval: { value, unit } },
  });

  describe('without a clamp, snaps the window/count ideal to the nearest nice width', () => {
    const cases: Array<[string, number, Resolution, string]> = [
      ['5m at high', 5 * MINUTE, 'high', '5s'],
      ['5m at low', 5 * MINUTE, 'low', '30s'],
      ['1h at high', HOUR, 'high', '1m'],
      ['12h at high', 12 * HOUR, 'high', '10m'],
      ['12h at low', 12 * HOUR, 'low', '1h'],
    ];

    it.each(cases)('%s → %s', (_label, windowMs, resolution, expected) => {
      expect(width(windowMs, resolution)).toBe(expected);
    });
  });

  describe('min_interval floors the width', () => {
    const cases: Array<[string, number, Resolution, string]> = [
      // The sparse-bucket case: a 30s-cadence source over a narrow window.
      // Unclamped these are 5s / 30s — at most one sample per bucket.
      ['5m at high, floored at 1m', 5 * MINUTE, minInterval(1, 'minutes'), '1m'],
      [
        '5m at low, floored at 1m',
        5 * MINUTE,
        { low: { min_interval: { value: 1, unit: 'minutes' } } },
        '1m',
      ],
      // A floor off the ladder steps up to the next width that respects it.
      ['5m at high, floored at 45s', 5 * MINUTE, minInterval(45, 'seconds'), '1m'],
      // A floor the width already clears leaves it untouched.
      ['12h at high, floored at 1m', 12 * HOUR, minInterval(1, 'minutes'), '10m'],
      // Beyond the ladder's reach the authored floor is used verbatim.
      ['5m at high, floored at 2y', 5 * MINUTE, minInterval(2, 'years'), '2y'],
    ];

    it.each(cases)('%s → %s', (_label, windowMs, resolution, expected) => {
      expect(width(windowMs, resolution)).toBe(expected);
    });
  });

  describe('max_interval caps the width', () => {
    const cases: Array<[string, number, Resolution, string]> = [
      [
        '12h at high, capped at 1m',
        12 * HOUR,
        { high: { max_interval: { value: 1, unit: 'minutes' } } },
        '1m',
      ],
      // A cap off the ladder steps down to the next width that respects it.
      [
        '12h at high, capped at 90s',
        12 * HOUR,
        { high: { max_interval: { value: 90, unit: 'seconds' } } },
        '1m',
      ],
      // A cap the width already respects leaves it untouched.
      [
        '5m at high, capped at 1m',
        5 * MINUTE,
        { high: { max_interval: { value: 1, unit: 'minutes' } } },
        '5s',
      ],
      // Below the ladder's reach the authored cap is used verbatim.
      [
        '12h at high, capped at 500ms',
        12 * HOUR,
        { high: { max_interval: { value: 500, unit: 'milliseconds' } } },
        '500ms',
      ],
    ];

    it.each(cases)('%s → %s', (_label, windowMs, resolution, expected) => {
      expect(width(windowMs, resolution)).toBe(expected);
    });
  });

  it('resolves a contradictory clamp to the floor', () => {
    const contradictory: Resolution = {
      high: {
        min_interval: { value: 5, unit: 'minutes' },
        max_interval: { value: 1, unit: 'minutes' },
      },
    };
    expect(width(12 * HOUR, contradictory)).toBe('5m');
  });

  it('returns a fresh interval, never the shared ladder entry', () => {
    const first = getBucketSize(0, 12 * HOUR, 'high');
    first.value = 999;
    expect(getBucketSize(0, 12 * HOUR, 'high')).toEqual({ value: 10, unit: 'minutes' });
  });

  it('uses a fixed resolution verbatim at any window', () => {
    const fixed: Resolution = { interval: { value: 7, unit: 'minutes' } };
    expect(width(5 * MINUTE, fixed)).toBe('7m');
    expect(width(30 * 24 * HOUR, fixed)).toBe('7m');
  });

  it('returns a fresh interval, never the fixed resolution’s own interval', () => {
    const fixed: Resolution = { interval: { value: 5, unit: 'minutes' } };
    const returned = getBucketSize(0, HOUR, fixed);
    returned.value = 999;
    expect(getBucketSize(0, HOUR, fixed)).toEqual({ value: 5, unit: 'minutes' });
  });

  it('returns a fresh interval, never the caller’s own clamp bound', () => {
    // The out-of-ladder floor is the path that hands back the authored bound.
    const clamp: Resolution = { high: { min_interval: { value: 2, unit: 'years' } } };
    const returned = getBucketSize(0, 5 * MINUTE, clamp);
    returned.value = 999;
    expect(getBucketSize(0, 5 * MINUTE, clamp)).toEqual({ value: 2, unit: 'years' });
  });
});
