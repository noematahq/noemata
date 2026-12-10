import { describe, expect, it } from 'vitest';
import type { TimeBound } from './timerange_types.ts';
import { formatTimeBound, parseTimeBound } from './timerange_url_format.ts';

describe('timerange URL format', () => {
  const cases: Array<[TimeBound, string]> = [
    ['now', 'now'],
    [{ value: -15, unit: 'minutes' }, 'now-15m'],
    [{ value: 1, unit: 'hours' }, 'now+1h'],
    [{ value: -7, unit: 'days' }, 'now-7d'],
    [{ value: -1, unit: 'months' }, 'now-1M'],
    [{ value: -500, unit: 'milliseconds' }, 'now-500ms'],
  ];

  it.each(cases)('formats %o as %s', (bound, str) => {
    expect(formatTimeBound(bound)).toBe(str);
  });

  it.each(cases)('parses %o from %s', (bound, str) => {
    expect(parseTimeBound(str)).toEqual(bound);
  });

  it('formats a zero offset as now', () => {
    expect(formatTimeBound({ value: 0, unit: 'minutes' })).toBe('now');
  });

  it('writes a fractional offset as a whole one in the largest exact unit', () => {
    expect({
      half_hour: formatTimeBound({ value: -0.5, unit: 'hours' }),
      day_and_a_half: formatTimeBound({ value: -1.5, unit: 'days' }),
      half_year: formatTimeBound({ value: 0.5, unit: 'years' }),
    }).toEqual({
      half_hour: 'now-30m',
      day_and_a_half: 'now-36h',
      half_year: 'now+4380h',
    });
  });

  it('keeps minutes (m) and months (M) distinct', () => {
    expect(parseTimeBound('now-5m')).toEqual({ value: -5, unit: 'minutes' });
    expect(parseTimeBound('now-5M')).toEqual({ value: -5, unit: 'months' });
  });

  it('round-trips richer date-math bounds verbatim (format ↔ parse)', () => {
    const strings = ['now-1d/d', 'now-1d-12h', 'now+1h-30m'];
    for (const str of strings) {
      expect(formatTimeBound(str)).toBe(str);
      expect(parseTimeBound(str)).toBe(str);
    }
  });

  it('formats ISO bounds verbatim but leaves them for the codec to decode as absolute', () => {
    expect(formatTimeBound('2026-05-30T00:00:00Z')).toBe('2026-05-30T00:00:00Z');
    expect(parseTimeBound('2026-05-30T00:00:00Z')).toBeUndefined();
  });

  it('returns undefined for strings outside the relative grammar', () => {
    expect(parseTimeBound('15m')).toBeUndefined();
    expect(parseTimeBound('now-2x')).toBeUndefined();
    expect(parseTimeBound('')).toBeUndefined();
  });
});
