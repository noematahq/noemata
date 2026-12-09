import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { LevelMeasure, ViewMeasure } from '@noemata/frames-schema/view/measure/measure.ts';

/**
 * What a measure needs from the table it is declared on before any dialect can
 * lower it. Shared by the author-time validation and by the engine's lowering,
 * so the two can never disagree about which measures are lowerable.
 */
export interface MeasureRequirements {
  /** Needs `timeseries` — the reading folds per series. */
  seriesKey: boolean;
  /** Needs `timestamp` — the reading orders a series' samples. */
  sampleTime: boolean;
  /** The counter a `rate` divides, which must be declared on the same table. */
  rateTarget?: string;
  /** The distribution a reading reads, which must be declared on the same table. */
  distributionTarget?: string;
  /**
   * The distribution field that target must declare for this reading to mean
   * anything — `mean` needs a `sum`, `minimum` a `min`. Absent for readings that
   * fold the buckets, which every distribution has.
   */
  distributionField?: 'sum' | 'min' | 'max';
}

/**
 * The folds that survive being applied twice: `f(f(a), f(b)) === f(a ∪ b)`.
 * `latest` does not (it ranks by time, not by value), and neither does `avg` —
 * a mean of means weights each series equally however many samples it carries.
 */
const DISTRIBUTING_FOLDS: ReadonlySet<string> = new Set(['sum', 'max', 'min']);

/**
 * A level whose `reduce` and `combine` are the same distributing fold needs no
 * series key: folding per series then across them equals folding over the rows
 * at once. Shared with the lowering, which drops the key on the same condition.
 */
export function levelFoldsDistribute(level: LevelMeasure): boolean {
  const reduce = level.reduce ?? 'latest';
  return DISTRIBUTING_FOLDS.has(reduce) && reduce === level.combine;
}

export function measureRequirements(measure: ViewMeasure): MeasureRequirements {
  if ('sli' in measure) {
    return { seriesKey: false, sampleTime: false };
  }
  if ('rate' in measure) {
    return { seriesKey: true, sampleTime: true, rateTarget: measure.rate.of };
  }
  if ('counter' in measure) {
    // A delta counter's samples are already increments — one plain aggregate,
    // no key and no ordering.
    const cumulative = measure.counter.temporality !== 'delta';
    return { seriesKey: cumulative, sampleTime: cumulative };
  }
  if ('distribution' in measure) {
    const cumulative = measure.distribution.temporality !== 'delta';
    return { seriesKey: cumulative, sampleTime: cumulative };
  }
  if ('level' in measure) {
    return {
      seriesKey: !levelFoldsDistribute(measure.level),
      sampleTime: (measure.level.reduce ?? 'latest') === 'latest',
    };
  }
  // Every remaining kind reads a distribution, and needs whatever that
  // distribution needs — which the target's own requirements already state, so
  // nothing is claimed here beyond the reference.
  const reading = fromExternalVariant(measure);
  return {
    seriesKey: false,
    sampleTime: false,
    distributionTarget: reading.value.of,
    ...(DISTRIBUTION_FIELD[reading.type] !== undefined
      ? { distributionField: DISTRIBUTION_FIELD[reading.type] }
      : {}),
  };
}

/** The distribution column each reading needs beyond the buckets. */
const DISTRIBUTION_FIELD: Record<string, 'sum' | 'min' | 'max' | undefined> = {
  mean: 'sum',
  minimum: 'min',
  maximum: 'max',
};

/**
 * The scalars every measure on a table shares once lowered. Table-scoped rather
 * than measure-scoped so that one `PARTITION BY` serves every measure a query
 * selects — the difference between one sort and one per measure.
 */
const SERIES_SCALARS = ['_series_key', '_series_prev_time'] as const;
/** Only a table declaring a series `start` partitions by epoch. */
const EPOCH_SCALARS = ['_series_epoch', '_epoch_prev_time'] as const;

/** What a table's shape decides about the names a measure occupies. */
export interface MeasureShape {
  hasStart: boolean;
  temporalityOf: (scalarName: string) => 'cumulative' | 'delta' | undefined;
}

/**
 * The scalars `name` occupies once lowered — its own, plus the helpers the
 * dialect derives. Only the names are dialect-independent; what they hold is
 * not, which is why this lives beside the requirements rather than in a
 * dialect.
 */
export function measureScalarNames(
  name: string,
  measure: ViewMeasure,
  shape: MeasureShape,
): string[] {
  if ('distribution' in measure) {
    return distributionScalarNames(name, measure.distribution, shape);
  }
  const { seriesKey, rateTarget, distributionTarget } = measureRequirements(measure);
  // A reading is one expression over its distribution's helpers, so it occupies
  // only its own name — the helpers belong to the distribution.
  if (distributionTarget !== undefined || !seriesKey) {
    return [name];
  }
  // A `where` colliding with a name the lowering never emits would reject a
  // frame that lowers fine, so the reserved set follows the same branches the
  // lowering takes: only a cumulative counter lags a value, and only a table
  // with a `start` partitions by epoch.
  const cumulative =
    rateTarget !== undefined
      ? shape.temporalityOf(rateTarget) === 'cumulative'
      : 'counter' in measure && measure.counter.temporality === 'cumulative';
  const lagged = rateTarget ?? ('counter' in measure ? name : undefined);
  return [
    name,
    ...(cumulative && lagged !== undefined ? [`${lagged}${PREV}`] : []),
    ...SERIES_SCALARS,
    ...(cumulative && shape.hasStart ? EPOCH_SCALARS : []),
  ];
}

/**
 * A distribution occupies no scalar of its own — it is not a reading — but it
 * does own the helpers its readings share.
 *
 * The reserved set follows the branches the lowering actually takes, for the
 * same reason {@link measureScalarNames} does: a name reserved but never emitted
 * rejects a frame that would have lowered fine. A delta distribution needs no
 * series key, and only a table declaring a `start` partitions by epoch.
 */
function distributionScalarNames(
  name: string,
  body: { temporality: 'cumulative' | 'delta'; sum?: string },
  shape: MeasureShape,
): string[] {
  const cumulative = body.temporality === 'cumulative';
  const declaresSum = body.sum !== undefined;
  return [
    `${name}${BUCKETS}`,
    `${name}${BOUNDS}`,
    `${name}${LADDERS}`,
    `${name}${TOTAL}`,
    ...(declaresSum ? [`${name}${SUM}`] : []),
    ...(cumulative ? [`${name}${PREV}`] : []),
    ...(cumulative && declaresSum ? [`${name}${SUM}${PREV}`] : []),
    ...(cumulative ? SERIES_SCALARS : []),
    ...(cumulative && shape.hasStart ? EPOCH_SCALARS : []),
  ];
}

export const PREV = 'Prev';
export const BUCKETS = 'Buckets';
export const BOUNDS = 'Bounds';
export const LADDERS = 'Ladders';
export const SUM = 'Sum';
export const TOTAL = 'Total';
