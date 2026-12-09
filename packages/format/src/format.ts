import type { TimeUnit } from '@noemata/std/timerange/timerange_types.ts';

export type FormatTimeUnit = TimeUnit | 'auto';

export type PercentScale = '0-1' | '0-100';

export type FormatPercentOptions = {
  input?: PercentScale;
  /** Maximum fraction digits. Defaults to `0`. */
  decimals?: number;
};

export type FormatPercent = 'percent' | { percent: FormatPercentOptions };

export type FormatNumberOptions = {
  /** Maximum fraction digits. Defaults to `2`. */
  decimals?: number;
  /** Use SI compact notation (e.g. `1.2K`, `3.4M`). Defaults to `true`. */
  compact?: boolean;
};

export type FormatNumber = 'number' | { number: FormatNumberOptions };

export type TimeUnitFormatOptions = {
  input?: TimeUnit;
  output?: FormatTimeUnit;
} & FormatNumberOptions;

export type FormatDurationOptions = TimeUnitFormatOptions;

/**
 * A duration. The bare `'duration'` reads a millisecond value and picks the
 * display unit from its magnitude; the object form names `input` (what the
 * value is in) and `output` (what to render it as) explicitly.
 *
 * There is deliberately no bare-unit shorthand. `{ "duration": "seconds" }`
 * read as *input* to everyone who wrote it and as *output* to the formatter,
 * so a seconds-valued column rendered 1000× off with nothing to catch it.
 * Naming the direction is the whole point.
 */
export type FormatDuration = 'duration' | { duration: FormatDurationOptions };

export type FormatRateOptions = TimeUnitFormatOptions;

/**
 * A per-unit-time rate. As with {@link FormatDuration}, the unit is named by
 * direction — `input` is the interval the value is already per, `output` the
 * one to render it per.
 */
export type FormatRate = 'rate' | { rate: FormatRateOptions };

/**
 * `decimal` uses 1000-based units (`KB`, `MB`, …); `binary` uses 1024-based
 * units (`KiB`, `MiB`, …). Defaults to `decimal`.
 */
export type FormatBytesBase = 'decimal' | 'binary';

export type FormatBytesOptions = {
  base?: FormatBytesBase;
} & FormatNumberOptions;

export type FormatBytes = 'bytes' | { bytes: FormatBytesOptions };

/**
 * Default `date-fns` pattern used by {@link FormatDate} when no explicit
 * `absolute` pattern is supplied. Mirrors the timerange display format.
 */
export const DEFAULT_DATE_PATTERN = 'MMM d, yyyy HH:mm';

/**
 * Threshold above which a relative-time formatter falls back to absolute
 * display. Expressed as a {@link TimeUnit} (interpreted as "1 of this unit")
 * or as an explicit millisecond count.
 */
export type FormatRelativeThreshold = TimeUnit | number;

export type FormatRelativeDateOptions = {
  /**
   * Reference point for the diff, as epoch ms. Optional in the persisted
   * spec — when a Format is dispatched through `getFormatter`, an omitted
   * `now` falls back to wall-clock time. The runtime factory
   * `getDateFormatter` requires it explicitly.
   */
  now?: number;
  /**
   * Switch to absolute display once `|now - value|` exceeds this threshold.
   * Defaults to `'days'` (1 day).
   */
  threshold?: FormatRelativeThreshold;
  /**
   * Append `' ago'` for past timestamps and prefix `'in '` for future ones.
   * Defaults to `true`.
   */
  suffix?: boolean;
};

export type FormatDateOptions = {
  /**
   * `date-fns` pattern for absolute display, rendered in UTC — the timezone
   * queries align their buckets to, so a value reads the same as the axis
   * beside it. Defaults to {@link DEFAULT_DATE_PATTERN}.
   */
  absolute?: string;
  /**
   * Show small deltas as human-readable relative text (e.g. "a few seconds
   * ago", "a minute ago"). When the delta exceeds the configured threshold,
   * falls back to absolute display.
   */
  relative?: FormatRelativeDateOptions;
};

/**
 * Which way a date reads, with each mode's defaults. This is what the `date`
 * slot's string position means — a mode, not a `date-fns` pattern: a pattern is
 * one setting of the absolute mode, so it belongs in `{ absolute }` beside the
 * relative options rather than sharing a position with the mode names.
 */
export type FormatDateMode = 'absolute' | 'relative';

/**
 * A timestamp. `'date'` renders it absolutely with {@link DEFAULT_DATE_PATTERN};
 * `'relative'` renders small deltas as human text ("a minute ago"), falling back
 * to absolute past the threshold. The object form names a mode outright, or
 * tunes either through {@link FormatDateOptions}.
 */
export type FormatDate = 'date' | 'relative' | { date: FormatDateMode | FormatDateOptions };

export type CurrencyCode = string;

export type FormatCurrencyOptions = {
  code: CurrencyCode;
} & FormatNumberOptions;

export type FormatCurrency = { currency: CurrencyCode | FormatCurrencyOptions };

/** Day-of-week name width (Intl `weekday`): `'narrow'` → M, `'short'` → Mon, `'long'` → Monday. */
export type FormatDayWidth = 'narrow' | 'short' | 'long';

/**
 * Render an ISO day-of-week number (1 = Monday … 7 = Sunday, as ClickHouse's
 * `toDayOfWeek` produces) as its localized weekday name. Uses `Intl` under the
 * hood, so it localizes once we thread a locale through.
 */
export type FormatDay = 'day' | { day: FormatDayWidth };

export type Format =
  | FormatPercent
  | FormatDuration
  | FormatRate
  | FormatBytes
  | FormatCurrency
  | FormatNumber
  | FormatDate
  | FormatDay;
