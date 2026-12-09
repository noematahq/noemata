import { describe, expect, it } from 'vitest';
import {
  agreedFormat,
  AXIS_HEADER_DATE_PATTERN,
  getBytesFormatter,
  getCurrencyFormatter,
  getDateFormatter,
  getDayFormatter,
  getDurationFormatter,
  getFormatter,
  getPercentFormatter,
  getRateFormatter,
} from './format_utils.ts';

describe('getDayFormatter', () => {
  it('renders ISO day-of-week numbers (Mon=1) as weekday names', () => {
    const narrow = getDayFormatter({ width: 'narrow' });
    expect([1, 2, 3, 4, 5, 6, 7].map(narrow)).toEqual(['M', 'T', 'W', 'T', 'F', 'S', 'S']);
    expect(getDayFormatter({ width: 'short' })(1)).toBe('Mon');
    expect(getDayFormatter({ width: 'long' })(7)).toBe('Sunday');
  });

  it('wraps values mod 7', () => {
    expect(getDayFormatter({ width: 'short' })(8)).toBe('Mon');
  });

  it('is reachable through getFormatter', () => {
    expect(getFormatter('day')(1)).toBe('Mon');
    expect(getFormatter({ day: 'long' })(3)).toBe('Wednesday');
  });
});

describe('getPercentFormatter', () => {
  it('formats a 0–1 ratio by default', () => {
    const fmt = getPercentFormatter();
    expect(fmt(0.5)).toBe('50%');
    expect(fmt(1)).toBe('100%');
    expect(fmt(0)).toBe('0%');
    expect(fmt(0.123)).toBe('12%');
  });

  it('supports a 0–100 input scale', () => {
    const fmt = getPercentFormatter({ input: '0-100' });
    expect(fmt(50)).toBe('50%');
    expect(fmt(100)).toBe('100%');
    expect(fmt(0)).toBe('0%');
  });
});

describe('getDurationFormatter', () => {
  it('formats milliseconds with explicit output', () => {
    const fmt = getDurationFormatter({ input: 'milliseconds', output: 'milliseconds' });
    expect(fmt(100)).toBe('100ms');
    expect(fmt(1.5)).toBe('1.5ms');
  });

  it('converts input to output unit', () => {
    const fmt = getDurationFormatter({ input: 'milliseconds', output: 'seconds' });
    expect(fmt(1000)).toBe('1s');
    expect(fmt(1500)).toBe('1.5s');
  });

  it('honors input unit when not milliseconds', () => {
    const fmt = getDurationFormatter({ input: 'seconds', output: 'minutes' });
    expect(fmt(120)).toBe('2m');
  });

  it('auto-picks a readable unit when output is omitted', () => {
    const fmt = getDurationFormatter();
    expect(fmt(0.5)).toBe('500µs');
    expect(fmt(100)).toBe('100ms');
    expect(fmt(1500)).toBe('1.5s');
    expect(fmt(120_000)).toBe('2m');
    expect(fmt(7_200_000)).toBe('2h');
  });

  it('treats output:"auto" the same as omitted', () => {
    const fmt = getDurationFormatter({ input: 'seconds', output: 'auto' });
    expect(fmt(120)).toBe('2m');
  });

  it('handles negative values', () => {
    const fmt = getDurationFormatter({ input: 'milliseconds', output: 'milliseconds' });
    expect(fmt(-100)).toBe('-100ms');
  });
});

describe('getRateFormatter', () => {
  it('formats a per-second rate', () => {
    const fmt = getRateFormatter({ input: 'seconds', output: 'seconds' });
    expect(fmt(10)).toBe('10/s');
  });

  it('converts input to output unit', () => {
    const fmt = getRateFormatter({ input: 'minutes', output: 'seconds' });
    // 120 per minute = 2 per second
    expect(fmt(120)).toBe('2/s');
  });

  it('auto-picks a readable unit when output is omitted', () => {
    const fmt = getRateFormatter({ input: 'seconds' });
    // tiny rate -> per-day
    expect(fmt(0.0001)).toBe('8.6/d');
    // moderate rate stays per-second
    expect(fmt(10)).toBe('10/s');
  });
});

describe('getCurrencyFormatter', () => {
  it('formats USD', () => {
    const fmt = getCurrencyFormatter('USD');
    expect(fmt(1234.5)).toBe('$1,234.50');
  });

  it('formats EUR', () => {
    const fmt = getCurrencyFormatter('EUR');
    expect(fmt(10)).toBe('€10.00');
  });

  it('honors decimals override', () => {
    const fmt = getCurrencyFormatter({ code: 'USD', decimals: 0 });
    expect(fmt(1234.5)).toBe('$1,235');
  });

  it('honors compact notation', () => {
    const fmt = getCurrencyFormatter({ code: 'USD', compact: true });
    expect(fmt(1_234_567)).toBe('$1.2M');
  });
});

describe('getBytesFormatter', () => {
  it('auto-ranges decimal units by default', () => {
    const fmt = getBytesFormatter();
    expect(fmt(0)).toBe('0 B');
    expect(fmt(512)).toBe('512 B');
    expect(fmt(1_500)).toBe('1.5 KB');
    expect(fmt(1_500_000)).toBe('1.5 MB');
    expect(fmt(2_500_000_000)).toBe('2.5 GB');
    expect(fmt(3_000_000_000_000)).toBe('3 TB');
  });

  it('uses binary units when base is binary', () => {
    const fmt = getBytesFormatter({ base: 'binary' });
    expect(fmt(1024)).toBe('1 KiB');
    expect(fmt(1024 * 1024)).toBe('1 MiB');
    expect(fmt(1536)).toBe('1.5 KiB');
  });

  it('honors decimals override', () => {
    const fmt = getBytesFormatter({ decimals: 2 });
    expect(fmt(1_234_567)).toBe('1.23 MB');
  });

  it('handles negative values', () => {
    const fmt = getBytesFormatter();
    expect(fmt(-1_500)).toBe('-1.5 KB');
  });

  it('caps at the largest unit', () => {
    const fmt = getBytesFormatter();
    expect(fmt(1e18)).toBe('1,000 PB');
  });
});

describe('getDateFormatter', () => {
  const NOON_UTC_2024_06_15 = Date.UTC(2024, 5, 15, 12, 0, 0);

  it('formats absolute dates with the default pattern by default', () => {
    const fmt = getDateFormatter();
    expect(fmt(NOON_UTC_2024_06_15)).toBe('Jun 15, 2024 12:00');
  });

  // Every expectation below is the UTC reading of a fixed instant, so the test
  // asserts the same thing whatever zone the host runs in. Thirty minutes into
  // 2026 UTC is the discriminating instant: a host behind UTC reads it as
  // December 31st and a host ahead of UTC reads a later hour, so only a
  // formatter reading UTC components produces these strings.
  describe('reads its components in UTC', () => {
    const JUST_INTO_2026_UTC = Date.UTC(2026, 0, 1, 0, 30, 0);

    it('renders the UTC date and time', () => {
      expect(getDateFormatter()(JUST_INTO_2026_UTC)).toBe('Jan 1, 2026 00:30');
      expect(getDateFormatter({ absolute: 'yyyy-MM-dd' })(JUST_INTO_2026_UTC)).toBe('2026-01-01');
    });

    it('renders the UTC weekday', () => {
      expect(getDateFormatter({ absolute: 'EEEE' })(JUST_INTO_2026_UTC)).toBe('Thursday');
    });

    it('renders zone tokens as UTC rather than the host offset', () => {
      expect(getDateFormatter({ absolute: "yyyy-MM-dd'T'HH:mm:ssXXX" })(JUST_INTO_2026_UTC)).toBe(
        '2026-01-01T00:30:00Z',
      );
      expect(getDateFormatter({ absolute: 'zzz' })(JUST_INTO_2026_UTC)).toBe('GMT+0');
    });

    it('falls back from a relative delta to the UTC absolute form', () => {
      const fmt = getDateFormatter({
        relative: { now: JUST_INTO_2026_UTC + 2 * 24 * 60 * 60 * 1000 },
        absolute: 'yyyy-MM-dd HH:mm',
      });
      expect(fmt(JUST_INTO_2026_UTC)).toBe('2026-01-01 00:30');
    });
  });

  it('honors a custom absolute pattern', () => {
    const fmt = getDateFormatter({ absolute: 'yyyy-MM-dd' });
    expect(fmt(NOON_UTC_2024_06_15)).toBe('2024-06-15');
  });

  it('renders relative phrases for small past deltas', () => {
    const now = NOON_UTC_2024_06_15;
    const fmt = getDateFormatter({ relative: { now } });
    expect(fmt(now - 10 * 1000)).toBe('less than 20 seconds ago');
    expect(fmt(now - 30 * 1000)).toBe('half a minute ago');
    expect(fmt(now - 60 * 1000)).toBe('1 minute ago');
    expect(fmt(now - 5 * 60 * 1000)).toBe('5 minutes ago');
    expect(fmt(now - 60 * 60 * 1000)).toBe('about 1 hour ago');
    expect(fmt(now - 3 * 60 * 60 * 1000)).toBe('about 3 hours ago');
  });

  it('renders relative phrases for small future deltas', () => {
    const now = NOON_UTC_2024_06_15;
    const fmt = getDateFormatter({ relative: { now, threshold: 'weeks' } });
    expect(fmt(now + 10 * 1000)).toBe('in less than 20 seconds');
    expect(fmt(now + 2 * 60 * 60 * 1000)).toBe('in about 2 hours');
  });

  it('falls back to absolute past the threshold', () => {
    const now = NOON_UTC_2024_06_15;
    // default threshold is 1 day; 2 days back is well past.
    const fmt = getDateFormatter({
      relative: { now },
      absolute: 'yyyy-MM-dd',
    });
    expect(fmt(now - 2 * 24 * 60 * 60 * 1000)).toBe('2024-06-13');
  });

  it('respects a numeric (ms) threshold', () => {
    const now = NOON_UTC_2024_06_15;
    const fmt = getDateFormatter({
      relative: { now, threshold: 30 * 1000 },
      absolute: 'yyyy-MM-dd',
    });
    expect(fmt(now - 10 * 1000)).toBe('less than 20 seconds ago');
    // 60s exceeds the 30s threshold -> absolute
    expect(fmt(now - 60 * 1000)).toBe('2024-06-15');
  });

  it('omits the ago/in suffix when suffix is false', () => {
    const now = NOON_UTC_2024_06_15;
    const fmt = getDateFormatter({ relative: { now, suffix: false } });
    expect(fmt(now - 10 * 1000)).toBe('less than 20 seconds');
    expect(fmt(now + 10 * 1000)).toBe('less than 20 seconds');
  });

  it('calls a thunk now per format invocation', () => {
    let tick = NOON_UTC_2024_06_15;
    const fmt = getDateFormatter({ relative: { now: () => tick } });
    expect(fmt(tick - 10 * 1000)).toBe('less than 20 seconds ago');
    tick += 60 * 1000;
    // The value is now ~70s in the past relative to the advanced clock.
    expect(fmt(NOON_UTC_2024_06_15 - 10 * 1000)).toBe('1 minute ago');
  });
});

describe('getFormatter', () => {
  it('returns percent formatter for "percent" shorthand', () => {
    const fmt = getFormatter('percent');
    expect(fmt(0.5)).toBe('50%');
  });

  it('returns percent formatter with 0–100 input', () => {
    const fmt = getFormatter({ percent: { input: '0-100' } });
    expect(fmt(50)).toBe('50%');
  });

  it('rounds a percent to at most `decimals` fraction digits', () => {
    const fmt = getFormatter({ percent: { decimals: 2 } });
    expect([0.0012, 0.125, 0.85, 0].map(fmt)).toEqual(['0.12%', '12.5%', '85%', '0%']);
    expect(getFormatter('percent')(0.0012)).toBe('0%');
  });

  it('returns a relative date formatter for the "relative" shorthand', () => {
    // No `now` to pin, so it reads wall-clock time — a minute back is stable.
    const fmt = getFormatter('relative');
    expect(fmt(Date.now() - 60 * 1000)).toBe('1 minute ago');
  });

  it('returns duration formatter for "duration" shorthand', () => {
    const fmt = getFormatter('duration');
    expect(fmt(1500)).toBe('1.5s');
  });

  it('returns duration formatter for an explicit output unit', () => {
    const fmt = getFormatter({ duration: { output: 'seconds' } });
    expect(fmt(1500)).toBe('1.5s');
  });

  it('returns duration formatter for { duration: { ... } }', () => {
    const fmt = getFormatter({ duration: { input: 'seconds', output: 'minutes' } });
    expect(fmt(120)).toBe('2m');
  });

  it('returns rate formatter for "rate" shorthand', () => {
    const fmt = getFormatter('rate');
    expect(fmt(10)).toBe('10/s');
  });

  it('returns rate formatter for an explicit output unit', () => {
    const fmt = getFormatter({ rate: { output: 'seconds' } });
    expect(fmt(10)).toBe('10/s');
  });

  it('returns rate formatter for { rate: { ... } }', () => {
    const fmt = getFormatter({ rate: { input: 'minutes', output: 'seconds' } });
    expect(fmt(120)).toBe('2/s');
  });

  it('returns currency formatter', () => {
    const fmt = getFormatter({ currency: 'USD' });
    expect(fmt(1234.5)).toBe('$1,234.50');
  });

  it('returns currency formatter with options', () => {
    const fmt = getFormatter({ currency: { code: 'USD', compact: true } });
    expect(fmt(1_234_567)).toBe('$1.2M');
  });

  it('returns bytes formatter for "bytes" shorthand', () => {
    const fmt = getFormatter('bytes');
    expect(fmt(1_500_000)).toBe('1.5 MB');
  });

  it('returns bytes formatter for { bytes: { ... } }', () => {
    const fmt = getFormatter({ bytes: { base: 'binary', decimals: 2 } });
    expect(fmt(1_572_864)).toBe('1.5 MiB');
  });

  it('returns date formatter for "date" shorthand', () => {
    const fmt = getFormatter('date');
    const noon = Date.UTC(2024, 5, 15, 12, 0, 0);
    expect(fmt(noon)).toMatch(/^Jun 15, 2024 \d{2}:\d{2}$/);
  });

  it('returns date formatter for an explicit absolute pattern', () => {
    const fmt = getFormatter({ date: { absolute: 'yyyy-MM-dd' } });
    expect(fmt(Date.UTC(2024, 5, 15, 12, 0, 0))).toBe('2024-06-15');
  });

  // The `date` slot's string position is the mode, so both names resolve to
  // that mode's defaults rather than being read as a pattern.
  it('reads { date: "relative" } as the mode', () => {
    const fmt = getFormatter({ date: 'relative' });
    expect(fmt(Date.now() - 60 * 1000)).toBe('1 minute ago');
  });

  it('reads { date: "absolute" } as the default-pattern mode', () => {
    expect(getFormatter({ date: 'absolute' })(Date.UTC(2024, 5, 15, 12, 0, 0))).toBe(
      getFormatter('date')(Date.UTC(2024, 5, 15, 12, 0, 0)),
    );
  });

  it('returns date formatter for { date: { relative: { ... } } }', () => {
    const now = Date.UTC(2024, 5, 15, 12, 0, 0);
    const fmt = getFormatter({ date: { relative: { now } } });
    expect(fmt(now - 10 * 1000)).toBe('less than 20 seconds ago');
  });
});

describe('AXIS_HEADER_DATE_PATTERN', () => {
  const formatHeader = getDateFormatter({ absolute: AXIS_HEADER_DATE_PATTERN });

  it('renders in UTC with the zone shown, independent of the host timezone', () => {
    // Noon UTC: a host-local formatter would render a different hour, so the
    // `12:00:00 UTC` here is what pins the timestamp to UTC.
    expect(formatHeader(Date.UTC(2024, 5, 15, 12, 0, 0))).toBe('Jun 15, 2024, 12:00:00 UTC');
  });

  it('reads an instant the same way a value formatter does', () => {
    // What a stat card or table cell renders through a `date` format, and what
    // a plot tooltip puts in its header over a temporal axis. The header form
    // carries seconds and the zone; the day and clock time are the same.
    const instant = Date.UTC(2026, 0, 1, 0, 30, 0);
    expect(getFormatter({ date: { absolute: 'MMM d, yyyy HH:mm' } })(instant)).toBe(
      'Jan 1, 2026 00:30',
    );
    expect(formatHeader(instant)).toBe('Jan 1, 2026, 00:30:00 UTC');
  });
});

describe('agreedFormat', () => {
  it('takes the format when every declared entry matches', () => {
    expect(agreedFormat(['duration', 'duration'])).toBe('duration');
  });

  it('reads an object form structurally, so key order does not split it', () => {
    expect(
      agreedFormat([
        { duration: { input: 'seconds', output: 'minutes' } },
        { duration: { output: 'minutes', input: 'seconds' } },
      ]),
    ).toEqual({ duration: { input: 'seconds', output: 'minutes' } });
  });

  it('lets an entry that declares nothing abstain', () => {
    expect(agreedFormat([undefined, 'bytes', undefined])).toBe('bytes');
  });

  it('yields nothing when two declared entries disagree', () => {
    expect(agreedFormat(['duration', 'bytes'])).toBeUndefined();
  });

  it('yields nothing when nothing is declared', () => {
    expect(agreedFormat([undefined, undefined])).toBeUndefined();
    expect(agreedFormat([])).toBeUndefined();
  });
});
