import { ts } from '@noemata/tinyschema';

export type TimeUnit =
  'milliseconds' | 'seconds' | 'minutes' | 'hours' | 'days' | 'weeks' | 'months' | 'years';

export const timeUnitSchema = ts.exact<TimeUnit>()(
  ts.def(
    'TimeUnit',
    ts.string(
      ts.enum('milliseconds', 'seconds', 'minutes', 'hours', 'days', 'weeks', 'months', 'years'),
    ),
  ),
);

export interface TimeInterval {
  value: number;
  unit: TimeUnit;
}

/**
 * Timezone for bucket alignment and display.
 *
 * Currently only `'UTC'` is supported. The type is reserved as a
 * literal union so consumers must opt into a specific tz; this keeps
 * the bucket-alignment story explicit (no implicit "server default")
 * and gives us a place to extend later without a wider refactor.
 *
 * Observable Plot only supports `'utc'` and `'browser'` for its time
 * scale, so any future expansion needs to pick a representation that
 * survives the round-trip into Plot.
 */
export type Timezone = 'UTC';

/**
 * The timezone Noemata reads time in: queries align their buckets to it and
 * every date formatter renders in it, so a value and the axis beside it agree.
 *
 * A configurable timezone has to move **two** seams, not just this constant:
 *
 * - The query thread. `useQuery` reads this value into `DBQueryContext.timezone`,
 *   and everything below takes the timezone from the context it is handed.
 * - The display formatters, which pin UTC themselves rather than reading a
 *   context: `getDateFormatter` (through `@date-fns/utc`'s `UTCDate`) and
 *   `getDayFormatter`. They have to take a timezone the way the query context
 *   does, or they keep rendering UTC beside axes that no longer do.
 *
 * One consumer constrains what a configurable value may be. The picker parses
 * typed dates with chrono, which resolves a `timezone` **string** against an
 * abbreviation map — `'UTC'` and `'CET'` are in it, an IANA name such as
 * `'Europe/Amsterdam'` is not, and chrono then falls back to the host's zone
 * with no error. A configurable timezone must reach chrono as a numeric offset
 * in minutes.
 */
export const DISPLAY_TIMEZONE: Timezone = 'UTC';

const timeIntervalSchema = ts.exact<TimeInterval>()(
  ts.def(
    'TimeInterval',
    ts.robject({
      value: ts.number(),
      unit: timeUnitSchema,
    }),
  ),
);

/**
 * A {@link TimeInterval} constrained to a positive whole number of units — the
 * form a *duration* must take, as opposed to an offset.
 *
 * A plain `TimeInterval` is deliberately unconstrained because a relative bound
 * is signed (`{ value: -15, unit: 'minutes' }` is "15 minutes ago"). A width
 * has no such reading: zero, negative, and fractional values all reach
 * consumers that reject them — ClickHouse's `toStartOfInterval` receives
 * `INTERVAL 0 SECOND`, and d3's bucket grid throws on anything but a positive
 * integer.
 */
export const positiveTimeIntervalSchema = ts.exact<TimeInterval>()(
  ts.def(
    'PositiveTimeInterval',
    ts.robject({
      value: ts.number({ minimum: 1, multipleOf: 1 }),
      unit: timeUnitSchema,
    }),
  ),
);

/**
 * A {@link TimeInterval} that offsets a comparison window: a nonzero whole
 * number of units, negative for an earlier window. A zero offset would compare
 * the window with itself.
 */
export const comparisonOffsetSchema = ts.exact<TimeInterval>()(
  ts.def(
    'ComparisonOffset',
    ts.robject({
      value: ts.oneOf([
        ts.number({ minimum: 1, multipleOf: 1 }),
        ts.number({ maximum: -1, multipleOf: 1 }),
      ]),
      unit: timeUnitSchema,
    }),
  ),
);

/**
 * Compact suffix for each {@link TimeUnit}, ordered so multi-character suffixes
 * (`ms`) precede their single-character prefixes (`m`) — both for the regex
 * alternation below and to keep `m` (minutes) / `M` (months) distinct. Single
 * source of truth for the URL grammar (`formatTimeBound`) and date-math
 * resolution (`resolveTimeBound`).
 */
export const UNIT_TO_SUFFIX: Record<TimeUnit, string> = {
  milliseconds: 'ms',
  seconds: 's',
  minutes: 'm',
  hours: 'h',
  days: 'd',
  weeks: 'w',
  months: 'M',
  years: 'y',
};

export const SUFFIX_TO_UNIT: Record<string, TimeUnit> = Object.fromEntries(
  Object.entries(UNIT_TO_SUFFIX).map(([unit, suffix]) => [suffix, unit as TimeUnit]),
);

/**
 * Whether a value names a {@link TimeUnit}. For runtime paths that receive a
 * unit the schema never checked — an `@expr/*` resolving to an interval — so
 * they reject the same values {@link timeUnitSchema} does.
 */
export function isTimeUnit(value: unknown): value is TimeUnit {
  return typeof value === 'string' && value in UNIT_TO_SUFFIX;
}

/** Regex alternation of the unit suffixes (`ms|s|m|h|d|w|M|y`). */
export const TIME_UNIT_SUFFIXES = Object.values(UNIT_TO_SUFFIX).join('|');

/**
 * Date-math grammar (Grafana / Kibana style): `now`, optionally followed by
 * one or more signed offset terms (`now-2d`, `now+1h-30m`) and an optional
 * `/unit` rounding operator that snaps to the start of that unit (`now-1d/d`).
 * Unit suffixes are case-sensitive so `m` (minutes) and `M` (months) differ.
 */
const DATE_MATH_SOURCE = `now(?:[+-]\\d+(?:${TIME_UNIT_SUFFIXES}))*(?:/(?:${TIME_UNIT_SUFFIXES}))?`;

/**
 * ISO-8601 date / datetime. Deliberately permissive — it accepts the common
 * `YYYY-MM-DD[THH:MM[:SS[.sss]]][Z|±HH:MM]` shapes rather than rejecting valid
 * datetimes; the precise check is left to `Date.parse` at resolution time.
 */
const ISO_DATE_SOURCE = `\\d{4}-\\d{2}-\\d{2}(?:[T ]\\d{2}:\\d{2}(?::\\d{2}(?:\\.\\d+)?)?(?:Z|[+-]\\d{2}:?\\d{2})?)?`;

/** Matches the date-math form of a {@link TimeBound} string. */
export const DATE_MATH_PATTERN = new RegExp(`^(?:${DATE_MATH_SOURCE})$`);

/** Matches the ISO-8601 form of a {@link TimeBound} string. */
export const ISO_DATE_PATTERN = new RegExp(`^(?:${ISO_DATE_SOURCE})$`);

/**
 * Matches the string form of a {@link TimeBound}: either date math
 * (`now`, `now-2d`, `now-1d/d`) or an ISO-8601 date/datetime. Resolution
 * distinguishes the two forms itself.
 */
export const TIME_BOUND_STRING_PATTERN = new RegExp(
  `^(?:(?:${DATE_MATH_SOURCE})|(?:${ISO_DATE_SOURCE}))$`,
);

/**
 * A point in (or relative to) time.
 *
 * - {@link TimeInterval} — a signed offset from now (e.g. `{ value: -15, unit: 'minutes' }`).
 * - A string in date-math form (`now`, `now-2d`, `now-1d/d`) or an ISO-8601
 *   date/datetime (`2026-05-30T00:00:00Z`). See {@link TIME_BOUND_STRING_PATTERN}.
 */
export type TimeBound = TimeInterval | string;

export const timeBoundSchema = ts.exact<TimeBound>()(
  ts.def(
    'TimeBound',
    ts.oneOf([timeIntervalSchema, ts.string({ pattern: TIME_BOUND_STRING_PATTERN.source })]),
  ),
);

export interface AbsoluteTimerange {
  /** Inclusive lower bound (unix ms) */
  start: number;
  /** Exclusive upper bound (unix ms) */
  end: number;
  /**
   * Offset of the comparison window, negative for an earlier window
   * (`{ value: -1, unit: 'weeks' }`). A `previous_period` shift moves a query's
   * window by this offset. Absent when the comparison is off.
   */
  comparison?: TimeInterval;
}

export interface RelativeTimerange extends AbsoluteTimerange {
  from: TimeBound;
  to: TimeBound;
  /** Display label (e.g. "Last 15 minutes", "Today"). Set when selected from a quick range. */
  label?: string;
}

export type Timerange = AbsoluteTimerange | RelativeTimerange;

export interface TimerangeExpand {
  expand: TimeInterval;
}

const timerangeExpandSchema = ts.exact<TimerangeExpand>()(
  ts.def(
    'TimerangeExpand',
    ts.robject({
      expand: timeIntervalSchema,
    }),
  ),
);

type TimerangeShiftInput = TimeInterval | 'previous_period';

const timerangeShiftInputSchema = ts.exact<TimerangeShiftInput>()(
  ts.def('TimerangeShiftInput', ts.oneOf([timeIntervalSchema, ts.string('previous_period')])),
);

export interface TimerangeShift {
  shift: TimerangeShiftInput;
}

export const timerangeShiftSchema = ts.exact<TimerangeShift>()(
  ts.def(
    'TimerangeShift',
    ts.robject({
      shift: timerangeShiftInputSchema,
    }),
  ),
);

/**
 * The window of the given width that ends where the current window ends,
 * e.g. the trailing hour of a five-minute occurrence window. A width, so
 * the interval must be positive and whole.
 */
export interface TimerangeWindow {
  window: TimeInterval;
}

const timerangeWindowSchema = ts.exact<TimerangeWindow>()(
  ts.def(
    'TimerangeWindow',
    ts.robject({
      window: positiveTimeIntervalSchema,
    }),
  ),
);

export type TimerangeTransform = TimerangeShift | TimerangeExpand | TimerangeWindow;

export const timerangeTransformSchema = ts.exact<TimerangeTransform>()(
  ts.def(
    'TimerangeTransform',
    ts.oneOf([timerangeShiftSchema, timerangeExpandSchema, timerangeWindowSchema]),
  ),
);

/**
 * An authored timerange: a `from` bound and an optional `to` bound. When `to`
 * is omitted it defaults to `now`.
 */
export interface TimerangeInput {
  from: TimeBound;
  to?: TimeBound;
}

export const timerangeInputSchema = ts.exact<TimerangeInput>()(
  ts.def(
    'TimerangeInput',
    ts.object(
      {
        from: timeBoundSchema,
        to: timeBoundSchema,
      },
      { required: ['from'] },
    ),
  ),
);
