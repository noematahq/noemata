import { queryColumnIdentifierTextSchema } from '@noemata/sql/query_fragment.ts';
import type { QueryValueExpressionText } from '@noemata/sql/structured_query.ts';
import {
  queryValueExpressionTextSchema,
  queryWhereExpressionTextSchema,
} from '@noemata/sql/structured_query.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import { ts } from '@noemata/tinyschema';
import type { Format } from '@noemata/format/format.ts';
import { formatSchema } from '../../format/format.ts';
import { framesDocument } from '../../schema_documents.ts';

/**
 * How one series' samples collapse over the window a query asks for.
 * `latest` is the snapshot a gauge reads; the folds are peaks/troughs/totals/
 * means across the samples of one series.
 */
type MeasureReduce = 'latest' | 'max' | 'min' | 'sum' | 'avg';

const measureReduceSchema = ts.exact<MeasureReduce>()(
  framesDocument.def('MeasureReduce', ts.string(ts.enum('latest', 'max', 'min', 'sum', 'avg'))),
);

/** How the per-series readings collapse into the row the query groups by. */
export type MeasureCombine = 'sum' | 'max' | 'min' | 'avg';

const measureCombineSchema = ts.exact<MeasureCombine>()(
  framesDocument.def('MeasureCombine', ts.string(ts.enum('sum', 'max', 'min', 'avg'))),
);

/**
 * What a counter's samples carry. `cumulative` is a running total, so the
 * reading is its increase; `delta` samples are already increments, which needs
 * no series key and no window — naming it lets the compiler drop machinery it
 * can then prove unnecessary.
 *
 * A source that mixes the two is two measures, added by a plain scalar: which
 * rows are which is a property of the data, so only a predicate can say it.
 */
export type MeasureTemporality = 'cumulative' | 'delta';

const measureTemporalitySchema = ts.exact<MeasureTemporality>()(
  framesDocument.def('MeasureTemporality', ts.string(ts.enum('cumulative', 'delta'))),
);

/** The presentation a measure's reading carries, exactly as a plain scalar's. */
interface MeasurePresentation {
  title?: string;
  format?: Format;
}

const measurePresentationProperties = {
  title: ts.string(),
  format: formatSchema,
};

/**
 * What the measure's rows look like: which value to read, and which rows are
 * selected. What makes one series distinct is the table's `identity` — a
 * property of the stream, not of the question asked of it.
 */
interface MeasureSource extends MeasurePresentation {
  /** The sample's value — a column or an expression over one row. */
  value: QueryValueExpressionText;
  /**
   * Predicate selecting this measure's rows — the *only* place to narrow a
   * measure, because filtering the reading afterwards cannot un-count the rows
   * it excluded.
   *
   * Keep it to columns the table's `identity` already covers (a key part, or a
   * subscript of a map key part). Such a predicate is constant across a series,
   * so it can be evaluated per row while every measure on the table shares one
   * partitioning — the difference between one sort and one sort per measure.
   *
   * **A cumulative counter must select only rows that can rise**, here — a
   * value that legitimately falls has no increase to report, and summing its
   * positive steps reports a figure many times the level it is measuring.
   * Read those as a `level` instead.
   */
  where?: QueryValueExpressionText;
}

const measureSourceProperties = {
  ...measurePresentationProperties,
  value: queryValueExpressionTextSchema,
  where: queryWhereExpressionTextSchema,
};

/**
 * A counter: the reading is how much it went up over the window. Exact at every
 * grain — the per-bucket readings of a bucketed query sum to the reading of the
 * whole window, so a chart and a KPI over one measure agree.
 */
export type CounterMeasure = MeasureSource & {
  /** Whether `value` can return NULL on selected rows. Defaults to true. */
  nullable?: boolean;
} & (
    | { temporality: 'delta' }
    | {
        temporality: 'cumulative';
        /**
         * Guarantees that values never decrease within a series and its declared accumulation
         * epoch, or across the whole series when no epoch is declared. Defaults to false.
         */
        monotonic?: boolean;
      }
  );

const deltaCounterMeasureSchema = ts.exact<CounterMeasure & { temporality: 'delta' }>()(
  framesDocument.def(
    'DeltaCounterMeasure',
    ts.object(
      {
        ...measureSourceProperties,
        temporality: ts.string(ts.enum('delta')),
        nullable: ts.boolean(),
      },
      { required: ['value', 'temporality'], additionalProperties: false },
    ),
  ),
);

const counterMeasureSchema = ts.exact<CounterMeasure>()(
  framesDocument.def(
    'CounterMeasure',
    ts.oneOf([
      deltaCounterMeasureSchema,
      ts.object(
        {
          ...measureSourceProperties,
          temporality: ts.string(ts.enum('cumulative')),
          nullable: ts.boolean(),
          monotonic: ts.boolean(),
        },
        { required: ['value', 'temporality'], additionalProperties: false },
      ),
    ]),
  ),
);

/**
 * A level: the reading is what the thing *was*, not how much it moved. Each
 * series collapses to one number ({@link LevelMeasure.reduce}) and those
 * combine across series ({@link LevelMeasure.combine}).
 */
export interface LevelMeasure extends MeasureSource {
  /**
   * Defaults to `latest` — the last sample value, which is what a gauge reads.
   *
   * `avg` is the reading a sampled gauge usually wants (utilization, queue
   * depth): the series' own mean over the window, so the reading does not swing
   * with wherever the last scrape happened to land. Prefer it over an `avg`
   * combine alone, which averages over *samples* and so weights an instance by
   * how often it reports.
   */
  reduce?: MeasureReduce;
  /**
   * Required: combining one series' reading with another's is a modelling
   * decision, not a default. Summing across series is right for a partitioned
   * total (heap used across pods) and wrong for a shared one (a queue depth
   * every replica reports), and the two are indistinguishable from here.
   */
  combine: MeasureCombine;
}

const levelMeasureSchema = ts.exact<LevelMeasure>()(
  framesDocument.def(
    'LevelMeasure',
    ts.object(
      { ...measureSourceProperties, reduce: measureReduceSchema, combine: measureCombineSchema },
      { required: ['value', 'combine'], additionalProperties: false },
    ),
  ),
);

/**
 * A counter's reading per second, over the span its samples actually cover
 * rather than the nominal window — a series observed for 30s of a 5m bucket
 * reads its own rate. A series with fewer than two samples in the group has no
 * elapsed time to divide by and contributes 0, so bucket at least twice the
 * emitter's cadence (`resolution.min_interval`) to keep that from reading as a
 * quiet series.
 */
export interface RateMeasure extends MeasurePresentation {
  /** The `counter` measure in the same `with` map to divide. */
  of: string;
}

const rateMeasureSchema = ts.exact<RateMeasure>()(
  framesDocument.def(
    'RateMeasure',
    ts.object(
      { ...measurePresentationProperties, of: queryColumnIdentifierTextSchema },
      { required: ['of'], additionalProperties: false },
    ),
  ),
);

/** A service-level indicator: the good event count divided by the total event count. */
export interface SLIMeasure extends MeasurePresentation {
  /** Counter measure for good events, on the same table. */
  good: string;
  /** Counter measure for all eligible events, on the same table. */
  total: string;
}

const sliMeasureSchema = ts.exact<SLIMeasure>()(
  framesDocument.def(
    'SLIMeasure',
    ts.object(
      {
        ...measurePresentationProperties,
        good: queryColumnIdentifierTextSchema,
        total: queryColumnIdentifierTextSchema,
      },
      { required: ['good', 'total'], additionalProperties: false },
    ),
  ),
);

/** Measures that do not require a series identity. */
export type ViewRowMeasure =
  { counter: CounterMeasure & { temporality: 'delta' } } | { sli: SLIMeasure };

export const viewRowMeasureSchema = ts.exact<ViewRowMeasure>()(
  framesDocument.def(
    'ViewRowMeasure',
    ts.taggedUnion([
      ts.robject(
        {
          counter: deltaCounterMeasureSchema,
        },
        { additionalProperties: false },
      ),
      ts.robject({ sli: sliMeasureSchema }, { additionalProperties: false }),
    ]),
  ),
);

/**
 * A histogram data point's shape: how many observations fell in each bucket of
 * a fixed ladder. **Not a reading, and not selectable** — a distribution is not
 * a number. Point a {@link QuantileMeasure} or a {@link DistributionReading} at
 * it by name, and select those.
 *
 * Declaring it once is what makes the readings cheap: the expensive part is
 * per-series and shared, so a p50, a p95 and a p99 over one distribution cost
 * one fold of the bucket arrays, not three.
 *
 * **A distribution must select exactly one metric.** The reading folds bucket
 * arrays elementwise, and two metrics with different ladders have nothing
 * meaningful to add — ClickHouse pads rather than refusing, so this is a silent
 * wrong answer if the `where` is loose. The lowering guards the quantile
 * (`bounds` is checked to be single-valued, else the reading is NULL), but the
 * `where` is still yours to get right.
 */
export interface DistributionMeasure extends MeasurePresentation {
  /**
   * Predicate selecting this distribution's rows — the *only* place to narrow
   * it, and the place the one-metric rule is enforced (see above).
   */
  where?: QueryValueExpressionText;
  /**
   * Per-bucket observation counts, as an array — OTel's `BucketCounts`. One
   * longer than {@link bounds}: the last bucket is the overflow above the
   * highest bound, which has no upper limit and so cannot be interpolated into.
   */
  buckets: QueryValueExpressionText;
  /** The bucket ladder's upper bounds, ascending — OTel's `ExplicitBounds`. */
  bounds: QueryValueExpressionText;
  /**
   * Required, for the same reason a counter needs it: `cumulative` buckets are
   * running totals, so the reading is their per-series increase; `delta` buckets
   * are already the window's own counts.
   */
  temporality: MeasureTemporality;
  /** The observations' total, needed by a `mean` reading — OTel's `Sum`. */
  sum?: QueryValueExpressionText;
  /** The point's smallest observation, needed by a `minimum` reading. */
  min?: QueryValueExpressionText;
  /** The point's largest observation, needed by a `maximum` reading. */
  max?: QueryValueExpressionText;
}

// Deliberately not a `MeasureSource`: that carries `value`, the one column a
// scalar measure reads, and a distribution's value *is* its buckets.
const distributionMeasureProperties = {
  ...measurePresentationProperties,
  where: queryWhereExpressionTextSchema,
  buckets: queryValueExpressionTextSchema,
  bounds: queryValueExpressionTextSchema,
  temporality: measureTemporalitySchema,
  sum: queryValueExpressionTextSchema,
  min: queryValueExpressionTextSchema,
  max: queryValueExpressionTextSchema,
};

const distributionMeasureSchema = ts.exact<DistributionMeasure>()(
  framesDocument.def(
    'DistributionMeasure',
    ts.object(distributionMeasureProperties, {
      required: ['buckets', 'bounds', 'temporality'],
      additionalProperties: false,
    }),
  ),
);

/**
 * A quantile read off a {@link DistributionMeasure}, interpolated linearly
 * within the bucket it lands in — the same approximation Prometheus makes, and
 * only ever as precise as the ladder. A quantile falling in the overflow bucket
 * reads the highest bound, because nothing above it is recorded.
 */
export interface QuantileMeasure extends MeasurePresentation {
  /** The `distribution` measure in the same `with` map to read. */
  of: string;
  /** Where to cut, in `[0, 1]` — `0.95` is p95. */
  at: number;
}

const quantileMeasureSchema = ts.exact<QuantileMeasure>()(
  framesDocument.def(
    'QuantileMeasure',
    ts.object(
      { ...measurePresentationProperties, of: queryColumnIdentifierTextSchema, at: ts.number() },
      { required: ['of', 'at'], additionalProperties: false },
    ),
  ),
);

/**
 * A whole-distribution statistic: `observations` counts them, `mean` averages
 * them, `minimum`/`maximum` take the extremes the points reported. None reads
 * the ladder, so all four are exact rather than interpolated.
 */
export interface DistributionReading extends MeasurePresentation {
  /** The `distribution` measure in the same `with` map to read. */
  of: string;
}

const distributionReadingProperties = {
  ...measurePresentationProperties,
  of: queryColumnIdentifierTextSchema,
};

const distributionReadingSchema = ts.exact<DistributionReading>()(
  framesDocument.def(
    'DistributionReading',
    ts.object(distributionReadingProperties, { required: ['of'], additionalProperties: false }),
  ),
);

/**
 * A metric reading declared by *what it is*; the engine decides how to compute
 * it, against the sample shape the table declares (its `timeseries` `identity`).
 * Nothing here names a column or a SQL function — a measure is data until the
 * dialect lowers it into ordinary view scalars.
 */
export type ViewMeasure =
  | { counter: CounterMeasure }
  | { level: LevelMeasure }
  | { rate: RateMeasure }
  | { sli: SLIMeasure }
  | { distribution: DistributionMeasure }
  | { quantile: QuantileMeasure }
  | { observations: DistributionReading }
  | { mean: DistributionReading }
  | { minimum: DistributionReading }
  | { maximum: DistributionReading };

export const viewMeasureSchema = ts.exact<ViewMeasure>()(
  framesDocument.def(
    'ViewMeasure',
    ts.taggedUnion([
      ts.robject({ counter: counterMeasureSchema }, { additionalProperties: false }),
      ts.robject({ level: levelMeasureSchema }, { additionalProperties: false }),
      ts.robject({ rate: rateMeasureSchema }, { additionalProperties: false }),
      ts.robject({ sli: sliMeasureSchema }, { additionalProperties: false }),
      ts.robject({ distribution: distributionMeasureSchema }, { additionalProperties: false }),
      ts.robject({ quantile: quantileMeasureSchema }, { additionalProperties: false }),
      ts.robject({ observations: distributionReadingSchema }, { additionalProperties: false }),
      ts.robject({ mean: distributionReadingSchema }, { additionalProperties: false }),
      ts.robject({ minimum: distributionReadingSchema }, { additionalProperties: false }),
      ts.robject({ maximum: distributionReadingSchema }, { additionalProperties: false }),
    ]),
  ),
);

/** Every `with`-entry key that makes the entry a measure rather than SQL. */
const MEASURE_KINDS = [
  'counter',
  'level',
  'rate',
  'sli',
  'distribution',
  'quantile',
  'observations',
  'mean',
  'minimum',
  'maximum',
] as const;

export function isViewMeasure(value: unknown): value is ViewMeasure {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  return MEASURE_KINDS.some((kind) => kind in value);
}

/** The presentation of whichever variant `measure` is. */
export function measurePresentation(measure: ViewMeasure): MeasurePresentation {
  return fromExternalVariant(measure).value;
}
