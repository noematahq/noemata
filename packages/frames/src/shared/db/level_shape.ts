import type { InternedHolder, InternedMark } from '@noemata/sql/interned_mark.ts';
import type { QueryIntervalUnit } from '@noemata/sql/query_node.ts';
import { intervalNodeUnit } from '@noemata/sql/query_interval.ts';
import { UnsupportedTimezoneError } from '@noemata/std/timerange/timerange_errors.ts';
import { bucketIntervalFrom, intervalToMs } from '@noemata/std/timerange/timerange_utils.ts';
import type { DBQueryContext } from './frame_runtime.ts';
import { TIME_END, TIME_GRAIN, TIME_INTERVAL, TIME_RANGE, TIME_START } from './frame_runtime.ts';
import type { LevelFilter, LevelFilters } from './level_filters.ts';
import { effectiveTimerange, WINDOW_END, WINDOW_START } from './window_macro.ts';

/**
 * `_time_start` for an unbounded query. The value keeps the cumulative
 * counter's window guard false for real rows and stays within the 2262 limit
 * of a nanosecond timestamp.
 */
const UNBOUNDED_WINDOW_START = Date.UTC(2200, 0, 1);

/**
 * How a level's view spec holds the values of its context:
 *
 * - `placeholders`: the window scalars and the window predicate's bounds are
 *   `int64` placeholders that hold no value (`windowPlaceholder`), named by
 *   the window value's name. The plan binds their values as parameters of
 *   those names followed by `suffix`, so one spec serves every window.
 * - `literals`: the window scalars are number literals. Only a level without
 *   a time range takes literals: its window values are the unbounded
 *   constants, so its spec also serves every window.
 *
 * In both modes, the filter predicates and `_time_interval` are placeholders
 * whose values the plan binds under their names followed by `suffix`. A
 * nested level's context names its placeholders that way
 * (`LevelParameters`, see `levelParameters`).
 */
export type LevelWindow = { literals: { suffix: string } } | { placeholders: { suffix: string } };

/** The placeholder suffix of `window`. */
export function windowSuffix(window: LevelWindow): string {
  return 'literals' in window ? window.literals.suffix : window.placeholders.suffix;
}

/** Placeholders named by the window values' own names, which a query's root level reads. */
export const ROOT_PLACEHOLDERS: LevelWindow = { placeholders: { suffix: '' } };

/** Literals for the window values and placeholders named by the other values' own names. */
export const ROOT_LITERALS: LevelWindow = { literals: { suffix: '' } };

/**
 * The values of the window scalars and of the window predicate's bounds under
 * `context`, by name. `_time_start` and `_time_end` are always present: a
 * cumulative-counter expression or the join target of a structured `from`
 * reads them even when the context has no time range, such as the table
 * schema query. Their far-future defaults keep the window guard false for
 * every real row. `_time_interval` and `_time_bucket_count` are not window
 * values: they depend only on the bucket interval ({@link levelValues}).
 */
export function windowValues(context: DBQueryContext): Readonly<Record<string, number>> {
  // Apply the context's window transform before building time scalars and
  // predicates. A `previous_period` transform uses the shifted window.
  const timerange = effectiveTimerange(context);
  if (timerange === undefined) {
    return { [TIME_START]: UNBOUNDED_WINDOW_START, [TIME_END]: UNBOUNDED_WINDOW_START };
  }
  // Filter rows through the rounded end, while time scalars use the selected
  // end. Apply the selected-end offset before the transform so
  // `previous_period` shifts the scalar values with the filter window.
  const unselectedMs =
    context.selectedEnd === undefined || context.timerange === undefined
      ? 0
      : context.timerange.end - context.selectedEnd;
  const end = timerange.end - unselectedMs;
  const windowMs = end - timerange.start;
  const interval = bucketIntervalFrom(context);
  return {
    [TIME_START]: timerange.start,
    [TIME_END]: end,
    [TIME_RANGE]: windowMs,
    [TIME_GRAIN]: interval === undefined ? windowMs : intervalToMs(interval),
    [WINDOW_START]: timerange.start,
    [WINDOW_END]: timerange.end,
  };
}

/**
 * The values of the placeholders a level of `context` with placeholders
 * reads, by base name: the {@link windowValues} and the values of `filters`,
 * the filters of `context`.
 */
export function placeholderValues(
  context: DBQueryContext,
  filters: LevelFilters,
): Readonly<Record<string, unknown>> {
  return filters.list.length === 0
    ? windowValues(context)
    : { ...windowValues(context), ...filters.values };
}

/**
 * The values a level of `context` binds under its placeholder suffix, by
 * base name: for a level with literals, the values of `filters`, the filters
 * of `context`, and for a level with placeholders, the
 * {@link placeholderValues}; and under a bucket interval, the interval in
 * milliseconds as `_time_interval` and its count as `_time_bucket_count`.
 */
export function levelValues(
  context: DBQueryContext,
  filters: LevelFilters,
  literals: boolean,
): Readonly<Record<string, unknown>> {
  const values = literals ? filters.values : placeholderValues(context, filters);
  const interval = bucketIntervalFrom(context);
  return interval === undefined
    ? values
    : { ...values, [TIME_INTERVAL]: intervalToMs(interval), [TIME_BUCKET_COUNT]: interval.value };
}

/**
 * The placeholder that holds the count of a level's bucket interval, followed
 * by the level's suffix. `_time_bucket` reads it with the bucket unit;
 * `_time_interval` holds the same interval in milliseconds.
 */
export const TIME_BUCKET_COUNT = '_time_bucket_count';

/** The unit of the bucket interval of `context`, or `undefined` for a context without one. */
function bucketUnit(context: DBQueryContext): QueryIntervalUnit | undefined {
  const interval = bucketIntervalFrom(context);
  return interval === undefined ? undefined : intervalNodeUnit(interval.unit);
}

/** The key of a bucket unit in the module constants of `LevelShape`: the unit, or `none`. */
type BucketUnitKey = QueryIntervalUnit | 'none';

/** The shapes of one window mode without filters and without a suffix. */
interface UnfilteredShapes {
  readonly bounded: Readonly<Record<BucketUnitKey, LevelShape>>;
  readonly unbounded: Readonly<Record<BucketUnitKey, LevelShape>>;
}

const NO_LEVEL_FILTERS: readonly LevelFilter[] = [];

/** The names of {@link windowValues} of a context without a time range. */
const UNBOUNDED_ROOT_VALUES: ReadonlySet<string> = new Set([TIME_START, TIME_END]);
const UNBOUNDED_BUCKET_ROOT_VALUES: ReadonlySet<string> = new Set([
  ...UNBOUNDED_ROOT_VALUES,
  TIME_INTERVAL,
  TIME_BUCKET_COUNT,
]);
/** The names of {@link windowValues} of a context with a time range. */
const BOUNDED_ROOT_VALUES: ReadonlySet<string> = new Set([
  TIME_START,
  TIME_END,
  TIME_RANGE,
  TIME_GRAIN,
  WINDOW_START,
  WINDOW_END,
]);
const BOUNDED_BUCKET_ROOT_VALUES: ReadonlySet<string> = new Set([
  ...BOUNDED_ROOT_VALUES,
  TIME_INTERVAL,
  TIME_BUCKET_COUNT,
]);
/** Value names bound by a level with literal windows and no filters ({@link levelValues}). */
const NO_VALUE_NAMES: ReadonlySet<string> = new Set();
const BUCKET_VALUE_NAMES: ReadonlySet<string> = new Set([TIME_INTERVAL, TIME_BUCKET_COUNT]);

/**
 * The shape of a level's context: what the level's view spec reads apart
 * from the values of its window, its filters, and its bucket interval, which
 * the plan binds as parameters. The shape holds the window mode and suffix,
 * whether the context has a time range, the bucket interval's unit, and each
 * filter's skeleton ({@link LevelFilter}). The shape of a level without
 * filters and without a suffix is one of the module constants of its window
 * mode, `bounded` and bucket unit, so two such shapes are equal when they are
 * the same object.
 */
export class LevelShape implements InternedHolder {
  readonly window: LevelWindow;
  /** Whether the context has a time range, which adds the window predicate, `_ts`, and the bounded window scalars. */
  readonly bounded: boolean;
  /**
   * The unit of the context's bucket interval, which adds `_time_bucket`
   * over an interval of that unit whose count is the `_time_bucket_count`
   * placeholder, and the `_time_interval` placeholder; `undefined` for a
   * context without a bucket interval.
   */
  readonly bucketUnit: QueryIntervalUnit | undefined;
  readonly filters: readonly LevelFilter[];

  private constructor(
    window: LevelWindow,
    bounded: boolean,
    bucketUnit: QueryIntervalUnit | undefined,
    filters: readonly LevelFilter[],
  ) {
    this.window = window;
    this.bounded = bounded;
    this.bucketUnit = bucketUnit;
    this.filters = filters;
  }

  /** The shapes without filters and without a suffix, by window mode, `bounded` and bucket unit. */
  static readonly #unfiltered = LevelShape.#unfilteredShapes();

  static #unfilteredShapes(): Readonly<Record<'literals' | 'placeholders', UnfilteredShapes>> {
    const shapes = (window: LevelWindow): UnfilteredShapes => {
      const units = (bounded: boolean): Readonly<Record<BucketUnitKey, LevelShape>> => {
        const shape = (unit: QueryIntervalUnit | undefined): LevelShape =>
          new LevelShape(window, bounded, unit, NO_LEVEL_FILTERS);
        return {
          none: shape(undefined),
          year: shape('year'),
          month: shape('month'),
          week: shape('week'),
          day: shape('day'),
          hour: shape('hour'),
          minute: shape('minute'),
          second: shape('second'),
          millisecond: shape('millisecond'),
        };
      };
      return { bounded: units(true), unbounded: units(false) };
    };
    return { literals: shapes(ROOT_LITERALS), placeholders: shapes(ROOT_PLACEHOLDERS) };
  }

  /**
   * The names of the values that a root level of this shape binds
   * (`rootLevelValues`), which follow from {@link bounded} and whether the
   * shape has a bucket interval.
   */
  get rootValues(): ReadonlySet<string> {
    if (this.bounded) {
      return this.bucketUnit === undefined ? BOUNDED_ROOT_VALUES : BOUNDED_BUCKET_ROOT_VALUES;
    }
    return this.bucketUnit === undefined ? UNBOUNDED_ROOT_VALUES : UNBOUNDED_BUCKET_ROOT_VALUES;
  }

  /**
   * Base names bound under this shape's suffix for an unfiltered level
   * ({@link levelValues}): {@link rootValues} for placeholder windows, or
   * bucket interval values for literal windows.
   */
  get valueNames(): ReadonlySet<string> {
    if ('placeholders' in this.window) {
      return this.rootValues;
    }
    return this.bucketUnit === undefined ? NO_VALUE_NAMES : BUCKET_VALUE_NAMES;
  }

  /**
   * Passes the predicates of the filters to `mark`. The window holds a
   * suffix, and a filter's key is the text of a predicate or the predicate.
   */
  markInterned(mark: InternedMark): void {
    for (const { predicate } of this.filters) {
      mark.node(predicate);
    }
  }

  /**
   * The shape of `context` read in `window` mode. Throws for a time zone
   * other than UTC. `filters` are the filters of `context`. Two readings of
   * the same filter texts give equal shapes; a context without filters read
   * without a suffix gives a module constant.
   */
  static of(context: DBQueryContext, filters: LevelFilters, window: LevelWindow): LevelShape {
    const timezone = context.timezone ?? 'UTC';
    if (timezone !== 'UTC') {
      throw new UnsupportedTimezoneError(timezone);
    }
    const bounded = effectiveTimerange(context) !== undefined;
    const unit = bucketUnit(context);
    if (filters.filters.length === 0 && windowSuffix(window) === '') {
      return LevelShape.#unfiltered['literals' in window ? 'literals' : 'placeholders'][
        bounded ? 'bounded' : 'unbounded'
      ][unit ?? 'none'];
    }
    return new LevelShape(window, bounded, unit, filters.filters);
  }

  /**
   * Whether the level context `context`, which holds no filter, has this
   * shape: the root level's (`ROOT_PLACEHOLDERS`) when `root`, and otherwise
   * a nested level's under this shape's suffix, as literals when it has no
   * time range. Throws for a time zone other than UTC, as {@link of} does.
   */
  readsUnfiltered(context: DBQueryContext, root: boolean): boolean {
    const timezone = context.timezone ?? 'UTC';
    if (timezone !== 'UTC') {
      throw new UnsupportedTimezoneError(timezone);
    }
    const { window } = this;
    const windowed = root
      ? window === ROOT_PLACEHOLDERS
      : 'literals' in window === (context.timerange === undefined);
    return (
      windowed &&
      this.filters.length === 0 &&
      (effectiveTimerange(context) !== undefined) === this.bounded &&
      bucketUnit(context) === this.bucketUnit
    );
  }

  /**
   * Whether `other` has the same window mode and suffix, `bounded`, bucket
   * unit, and filters: the same filter keys and the same tables of each
   * filter.
   */
  equals(other: LevelShape): boolean {
    if (other === this) {
      return true;
    }
    const { window, filters } = this;
    if (
      'literals' in window !== 'literals' in other.window ||
      windowSuffix(window) !== windowSuffix(other.window) ||
      other.bounded !== this.bounded ||
      other.bucketUnit !== this.bucketUnit ||
      other.filters.length !== filters.length
    ) {
      return false;
    }
    return filters.every((filter, index) => {
      const theirs = other.filters[index]!;
      const tables = filter.tables;
      return (
        theirs.key === filter.key &&
        theirs.tables?.length === tables?.length &&
        (tables ?? []).every((table, at) => theirs.tables?.[at] === table)
      );
    });
  }
}
