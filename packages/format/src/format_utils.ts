import { format } from 'd3-format';
import { UTCDate } from '@date-fns/utc/date';
import { format as formatDate } from 'date-fns/format';
import { formatDistance } from 'date-fns/formatDistance';
import { stringify } from '@noemata/std/stringify.ts';
import { DISPLAY_TIMEZONE, type TimeUnit } from '@noemata/std/timerange/timerange_types.ts';
import { TIME_UNIT_MS } from '@noemata/std/timerange/timerange_utils.ts';
import { DEFAULT_DATE_PATTERN } from './format.ts';
import type {
  Format,
  FormatBytes,
  FormatBytesOptions,
  FormatBytesBase,
  FormatCurrency,
  FormatCurrencyOptions,
  FormatDate,
  FormatDateMode,
  FormatDateOptions,
  FormatDay,
  FormatDayWidth,
  FormatDuration,
  FormatNumber,
  FormatNumberOptions,
  FormatPercent,
  FormatRate,
  FormatRelativeDateOptions,
  FormatRelativeThreshold,
  FormatPercentOptions,
  TimeUnitFormatOptions,
} from './format.ts';

// Import from the submodule entry points rather than the package barrels. The
// `date-fns` barrel re-exports ~200 functions, so any import of it pulls the
// whole library's module graph; these entries pull only `UTCDate`, `format`,
// `formatDistance`, and their deps.

const TIME_UNIT_LABEL: Record<TimeUnit, string> = {
  milliseconds: 'ms',
  seconds: 's',
  minutes: 'm',
  hours: 'h',
  days: 'd',
  weeks: 'w',
  months: 'mo',
  years: 'y',
};

export interface NumberFormatter {
  (value: number): string;
}

/**
 * Pick the most readable {@link TimeUnit} for a value expressed in
 * milliseconds. Used to resolve `output: 'auto'` for duration.
 */
function pickAutoDurationUnit(valueMs: number): TimeUnit {
  const abs = Math.abs(valueMs);
  if (abs < TIME_UNIT_MS.seconds) return 'milliseconds';
  if (abs < TIME_UNIT_MS.minutes) return 'seconds';
  if (abs < TIME_UNIT_MS.hours) return 'minutes';
  if (abs < TIME_UNIT_MS.days) return 'hours';
  if (abs < TIME_UNIT_MS.weeks) return 'days';
  if (abs < TIME_UNIT_MS.months) return 'weeks';
  if (abs < TIME_UNIT_MS.years) return 'months';
  return 'years';
}

const TIME_UNIT_ORDER: TimeUnit[] = [
  'milliseconds',
  'seconds',
  'minutes',
  'hours',
  'days',
  'weeks',
  'months',
  'years',
];

/**
 * For a per-millisecond rate, pick the smallest {@link TimeUnit} that
 * yields a magnitude >= 1 when scaled.
 */
function pickAutoRateUnit(perMs: number): TimeUnit {
  return TIME_UNIT_ORDER.find((u) => Math.abs(perMs * TIME_UNIT_MS[u]) >= 1) ?? 'years';
}

function formatDurationValue(value: number, unit: TimeUnit, numberFmt: NumberFormatter): string {
  if (unit === 'milliseconds') {
    const abs = Math.abs(value);
    if (abs > 0 && abs < 1) {
      const sign = value < 0 ? '-' : '';
      return `${sign}${numberFmt(abs * 1000)}µs`;
    }
  }
  return `${numberFmt(value)}${TIME_UNIT_LABEL[unit]}`;
}

export function getPercentFormatter({
  input = '0-1',
  decimals = 0,
}: FormatPercentOptions = {}): NumberFormatter {
  const divisor = input === '0-100' ? 100 : 1;
  // `~` trims trailing zeros, so `decimals` is a maximum.
  const fmt = format(`.${decimals}~%`);
  return (value: number) => fmt(value / divisor);
}

export function getNumberFormatter({
  decimals = 2,
  compact = true,
}: FormatNumberOptions = {}): NumberFormatter {
  const fmt = new Intl.NumberFormat('en-US', {
    notation: compact ? 'compact' : 'standard',
    maximumFractionDigits: decimals,
  });
  return (value: number) => fmt.format(value);
}

export function getDurationFormatter({
  input = 'milliseconds',
  output = 'auto',
  decimals = 1,
  compact = false,
}: TimeUnitFormatOptions = {}): NumberFormatter {
  const inputMs = TIME_UNIT_MS[input];
  const numberFmt = getNumberFormatter({ decimals, compact });

  return (value: number) => {
    const valueMs = value * inputMs;
    const unit = output === 'auto' ? pickAutoDurationUnit(valueMs) : output;
    const converted = valueMs / TIME_UNIT_MS[unit];
    return formatDurationValue(converted, unit, numberFmt);
  };
}

export function getRateFormatter({
  input = 'seconds',
  output = 'auto',
  decimals = 1,
  compact = true,
}: TimeUnitFormatOptions = {}): NumberFormatter {
  const inputMs = TIME_UNIT_MS[input];
  const numberFmt = getNumberFormatter({ decimals, compact });

  return (value: number) => {
    if (value === 0) {
      const unit = output === 'auto' ? input : output;
      return `0/${TIME_UNIT_LABEL[unit]}`;
    }
    const unit = output === 'auto' ? pickAutoRateUnit(value / inputMs) : output;
    const scaled = (value * TIME_UNIT_MS[unit]) / inputMs;
    return `${numberFmt(scaled)}/${TIME_UNIT_LABEL[unit]}`;
  };
}

const currencyFormatterCache = new Map<string, Intl.NumberFormat>();

function getIntlCurrencyFormatter({
  code,
  decimals,
  compact,
}: Required<Pick<FormatCurrencyOptions, 'code'>> &
  Pick<FormatCurrencyOptions, 'decimals' | 'compact'>): Intl.NumberFormat {
  const key = `${code}|${decimals ?? ''}|${compact ? 1 : 0}`;
  let cached = currencyFormatterCache.get(key);
  if (!cached) {
    cached = new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: code,
      notation: compact ? 'compact' : 'standard',
      ...(decimals !== undefined
        ? { minimumFractionDigits: decimals, maximumFractionDigits: decimals }
        : {}),
    });
    currencyFormatterCache.set(key, cached);
  }
  return cached;
}

function resolveCurrency(value: string | FormatCurrencyOptions): FormatCurrencyOptions {
  return typeof value === 'string' ? { code: value } : value;
}

export function getCurrencyFormatter(options: string | FormatCurrencyOptions): NumberFormatter {
  const { code, decimals, compact = false } = resolveCurrency(options);
  const fmt = getIntlCurrencyFormatter({ code, decimals, compact });
  return (value: number) => fmt.format(value);
}

const BYTES_UNITS: Record<FormatBytesBase, readonly string[]> = {
  decimal: ['B', 'KB', 'MB', 'GB', 'TB', 'PB'],
  binary: ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'],
};

export function getBytesFormatter({
  base = 'decimal',
  decimals = 1,
  compact = false,
}: FormatBytesOptions = {}): NumberFormatter {
  const step = base === 'binary' ? 1024 : 1000;
  const units = BYTES_UNITS[base];
  const numberFmt = getNumberFormatter({ decimals, compact });

  return (value: number) => {
    const sign = value < 0 ? '-' : '';
    let abs = Math.abs(value);
    let i = 0;
    while (abs >= step && i < units.length - 1) {
      abs /= step;
      i++;
    }
    return `${sign}${numberFmt(abs)} ${units[i]}`;
  };
}

// A reference week whose 1st is a Monday (2024-01-01 is a Monday), so an ISO
// day-of-week (1 = Mon … 7 = Sun) maps to Jan 1..7 2024 for Intl weekday naming.
const DOW_REFERENCE_MONDAY_MS = Date.UTC(2024, 0, 1);

/**
 * Format an ISO day-of-week number (1 = Monday … 7 = Sunday) as its localized
 * weekday name. Values wrap mod 7, so `8` reads as Monday.
 */
export function getDayFormatter({
  width = 'short',
}: { width?: FormatDayWidth } = {}): NumberFormatter {
  const fmt = new Intl.DateTimeFormat('en-US', { weekday: width, timeZone: 'UTC' });
  return (value: number) => {
    const mondayZeroed = (((Math.round(value) - 1) % 7) + 7) % 7;
    return fmt.format(DOW_REFERENCE_MONDAY_MS + mondayZeroed * TIME_UNIT_MS.days);
  };
}

function resolveDayWidth(value: FormatDay): FormatDayWidth {
  return typeof value === 'string' ? 'short' : value.day;
}

function resolveThresholdMs(threshold: FormatRelativeThreshold = 'days'): number {
  return typeof threshold === 'number' ? threshold : TIME_UNIT_MS[threshold];
}

/**
 * Runtime form of {@link FormatRelativeDateOptions} that also accepts a
 * thunk for `now`, used e.g. by React components that want the reference
 * time to refresh on every render.
 */
type DateFormatterRelativeOptions = Omit<FormatRelativeDateOptions, 'now'> & {
  now: number | (() => number);
};

export type DateFormatterOptions = Omit<FormatDateOptions, 'relative'> & {
  relative?: DateFormatterRelativeOptions;
};

function resolveNowMs(now: DateFormatterRelativeOptions['now']): number {
  return typeof now === 'function' ? now() : now;
}

/**
 * Format an epoch-millisecond timestamp with a `date-fns` pattern, reading its
 * components in UTC — the timezone `DISPLAY_TIMEZONE` names, which is the one
 * queries align their buckets to — rather than in the host's zone.
 *
 * `UTCDate` is a `Date` whose component getters, `getTimezoneOffset` included,
 * report UTC, so every pattern token follows: `HH` gives the UTC hour, and
 * `XXX` / `zzz` give `Z` / `GMT+0` instead of the host's offset. A configurable
 * timezone would swap it for `@date-fns/tz`'s `TZDate`, leaving the pattern
 * vocabulary unchanged.
 */
function formatDateInDisplayZone(valueMs: number, pattern: string): string {
  return formatDate(new UTCDate(valueMs), pattern);
}

export function getDateFormatter(options: DateFormatterOptions = {}): NumberFormatter {
  const pattern = options.absolute ?? DEFAULT_DATE_PATTERN;
  const formatAbsolute = (valueMs: number): string => formatDateInDisplayZone(valueMs, pattern);

  const relative = options.relative;
  if (!relative) {
    return formatAbsolute;
  }

  const thresholdMs = resolveThresholdMs(relative.threshold);
  const addSuffix = relative.suffix ?? true;

  return (valueMs: number) => {
    const nowMs = resolveNowMs(relative.now);
    if (Math.abs(valueMs - nowMs) >= thresholdMs) {
      return formatAbsolute(valueMs);
    }
    // Distances above a month are counted in calendar units, so the two
    // instants are read in the same zone the absolute branch renders in.
    return formatDistance(new UTCDate(valueMs), new UTCDate(nowMs), {
      addSuffix,
      includeSeconds: true,
    });
  };
}

/**
 * Bridge a persisted {@link FormatDate} spec (where `relative.now` is
 * optional) into the strict {@link DateFormatterOptions} that
 * `getDateFormatter` expects. When the spec omits `now`, fall back to
 * wall-clock time evaluated per format call.
 */
function resolveDate(value: FormatDateMode | FormatDateOptions): DateFormatterOptions {
  if (typeof value === 'string') {
    return value === 'relative' ? resolveDate({ relative: {} }) : {};
  }
  const { absolute, relative } = value;
  if (!relative) {
    return { absolute };
  }
  return {
    absolute,
    relative: { ...relative, now: relative.now ?? (() => Date.now()) },
  };
}

export function getFormatter(fmt: Format): NumberFormatter {
  if (typeof fmt === 'string') {
    switch (fmt) {
      case 'percent':
        return getPercentFormatter();
      case 'duration':
        return getDurationFormatter();
      case 'rate':
        return getRateFormatter();
      case 'bytes':
        return getBytesFormatter();
      case 'number':
        return getNumberFormatter();
      case 'date':
        return getDateFormatter();
      case 'relative':
        return getDateFormatter(resolveDate('relative'));
      case 'day':
        return getDayFormatter();
    }
  }

  if ('percent' in fmt) {
    return getPercentFormatter((fmt as Exclude<FormatPercent, string>).percent);
  }
  if ('duration' in fmt) {
    return getDurationFormatter((fmt as Exclude<FormatDuration, string>).duration);
  }
  if ('rate' in fmt) {
    return getRateFormatter((fmt as Exclude<FormatRate, string>).rate);
  }
  if ('bytes' in fmt) {
    return getBytesFormatter((fmt as Exclude<FormatBytes, string>).bytes);
  }
  if ('number' in fmt) {
    return getNumberFormatter((fmt as Exclude<FormatNumber, string>).number);
  }
  if ('date' in fmt) {
    return getDateFormatter(resolveDate((fmt as Exclude<FormatDate, string>).date));
  }
  if ('day' in fmt) {
    return getDayFormatter({ width: resolveDayWidth(fmt as FormatDay) });
  }
  return getCurrencyFormatter((fmt as FormatCurrency).currency);
}

/**
 * Auto-ranging duration formatter. Given a value in milliseconds,
 * picks the most readable unit (µs, ms, s, m, …) automatically.
 */
export function formatDurationAuto(ms: number): string {
  return getDurationFormatter({ input: 'milliseconds', output: 'auto' })(ms);
}

/**
 * The pattern a plot tooltip heads a temporal axis with (e.g.
 * `Jun 27, 2026, 14:30:00 UTC`): the full date, the second the sample falls on,
 * and the zone it is read in. Pass it to {@link getDateFormatter} like any other
 * pattern, so one engine renders it and every other date.
 *
 * The zone is a quoted literal because the pattern's own zone tokens spell UTC
 * as `GMT+0` / `Z`, neither of which reads as a zone name. It is built from
 * {@link DISPLAY_TIMEZONE}, so it names whatever the dates are rendered in.
 */
export const AXIS_HEADER_DATE_PATTERN = `MMM d, yyyy, HH:mm:ss '${DISPLAY_TIMEZONE}'`;

/**
 * The one format a set of columns agrees on, or `undefined` when they disagree.
 *
 * The rule for every surface that has to render several columns' values through
 * a single formatter — a plot axis or colour scale shared by marks, a value list
 * folded into one series column. An entry declaring nothing does not veto,
 * since a column with no declared format has no reading to contradict; every
 * declared entry must be equal, since a duration and a count rendered the same
 * way would misread one of them.
 */
export function agreedFormat(formats: Iterable<Format | undefined>): Format | undefined {
  let agreed: Format | undefined;
  let agreedKey: string | undefined;
  for (const format of formats) {
    if (format === undefined) {
      continue;
    }
    const key = stringify(format);
    if (agreed === undefined) {
      agreed = format;
      agreedKey = key;
    } else if (key !== agreedKey) {
      return undefined;
    }
  }
  return agreed;
}
