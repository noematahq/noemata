import { ONE, ZERO as INTEGER_ZERO } from '@noemata/sql/query_literals.ts';
import { TIME_START } from '@noemata/frames/shared/db/frame_runtime.ts';
import {
  viewMeasureOf,
  type MeasureSQLField,
  type ViewMeasureDefinition,
} from '@noemata/frames-schema/view/measure/measure_node.ts';
import {
  counterDefinitionNamed,
  distributionDefinitionNamed,
} from '@noemata/frames/shared/view/measure/measure_scalars.ts';
import { q, type QueryExpressionNode, type QueryBuilder } from '@noemata/sql/query_node.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import {
  type ViewScalarNode,
  ViewExpressionScalarNode,
  ViewMeasureScalarNode,
  type ViewExpressionScalarBody,
} from '@noemata/frames/shared/view/model/view_scalar_node.ts';
import type { ViewRelationTimeseries } from '@noemata/frames/shared/view/model/view_relation_node.ts';
import type {
  MeasureLoweringTable,
  ViewDialect,
} from '@noemata/frames/shared/view/measure/view_dialect.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type {
  CounterMeasure,
  DistributionMeasure,
  DistributionReading,
  LevelMeasure,
  MeasureCombine,
  MeasureTemporality,
  QuantileMeasure,
  RateMeasure,
} from '@noemata/frames-schema/view/measure/measure.ts';
import {
  BOUNDS,
  BUCKETS,
  LADDERS,
  levelFoldsDistribute,
  SUM,
  TOTAL,
} from '@noemata/frames/shared/view/measure/measure_requirements.ts';
import { isMeasureLowerable } from '@noemata/frames/shared/view/measure/validate_measures.ts';
import { clickhousePendingTables } from '../tables/pending_table_dialect.ts';
import { lowerSLI } from './lower_sli.ts';

/** The `DateTime64` scale of nanoseconds. */
const NANOSECOND_SCALE = q.cached.number(9);

/**
 * Names shared by every measure on a table, so they emit one definition and one
 * `PARTITION BY` however many measures a query selects. ClickHouse dedupes
 * window specs by resolved expression, so sharing the *expression* is what
 * collapses the sorts; sharing the name keeps the emitted view readable too.
 *
 * Measured on three real measures over a 2h window: per-measure keys cost 6
 * sorts / 3 windows / 4.27s, these cost 2 sorts / 1 window / 1.80s.
 */
export const SERIES_KEY = '_series_key';
export const SERIES_EPOCH = '_series_epoch';
const SERIES_PREV_TIME = '_series_prev_time';
const EPOCH_PREV_TIME = '_epoch_prev_time';
/** Per-measure, because it lags that measure's own value expression. */
const PREV_SUFFIX = 'Prev';

/**
 * A collision merges two series into one silently, so the width is a real
 * choice — but 128 bits is not free here. Measured on the same three-measure
 * query over 2h of live data, identical readings from all three:
 * `cityHash64` 2.13s, `sipHash64` 3.96s, `sipHash128` 3.99s. The key hashes a
 * wide `ResourceAttributes` map on every row, which is what makes the width
 * cost 1.9x rather than the ~8% a narrow key shows.
 *
 * At 64 bits an accidental collision is ~n²/2⁶⁵ — 3.7e-11 at the 37,028 series
 * measured in one scan, and it scales with series *per query*, not lifetime. It
 * is not a keyed hash, so an attacker who controls attribute values could
 * construct one; the blast radius is two merged series, and `sipHash64` is the
 * drop-in if that enters the threat model.
 */
export const SERIES_HASH = 'cityHash64';

/** The array fold that combines per-series readings across series. */
export const COMBINE_FUNCTION: Record<MeasureCombine, string> = {
  sum: 'arraySum',
  max: 'arrayMax',
  min: 'arrayMin',
  avg: 'arrayAvg',
};

/**
 * The `ViewMeasureLowering` of ClickHouse: each `measure` scalar of
 * `subset` becomes the chain of ClickHouse expressions that computes it, and
 * a `subset` without a measure is returned unchanged.
 *
 * This is the only place a measure becomes SQL, and it runs before the view
 * spec is built: the spec reads each scalar's aggregate and its filter off
 * the expression tree, so a measure's `where` reaches the scan narrowing as
 * the aggregate's `filter` slot — a pre-built {@link QueryAggregateCallNode}
 * for a measure-derived scalar, the parsed text for an authored one. Every
 * later pass sees only expression scalars.
 *
 * The lowering embeds the table's series fields and the measure's SQL fields
 * as query nodes. Lowered scalars therefore retain the authored nodes and
 * their document positions.
 *
 * Every kind lowers to **plain aggregates** over the table's rows, plus (for a
 * cumulative counter) row-level lag scalars. Nothing depends on the grain the
 * reading is asked at, and a reading that folds per series does so inside one
 * aggregate — a map keyed by series — rather than a second query level. That is
 * what lets a measure work in raw SQL as well as in a structured query.
 *
 * A counter's per-bucket readings sum to the reading of the whole window. A rate
 * is not additive that way and does not claim to be: it is each series' own rise
 * over its own elapsed time (see {@link lowerRate}).
 */
export function lowerMeasures(
  table: MeasureLoweringTable,
  subset: ReadonlyMap<string, ViewScalarNode>,
): ReadonlyMap<string, ViewExpressionScalarNode> {
  if (!subset.values().some((scalar) => scalar instanceof ViewMeasureScalarNode)) {
    // TypeScript cannot narrow a `Map`'s value type in place, so the walk
    // above stands in for the assertion.
    return subset as ReadonlyMap<string, ViewExpressionScalarNode>;
  }

  const build = table.cached;
  const scalars = new Map<string, ViewExpressionScalarNode>();
  for (const [name, scalar] of subset) {
    if (!(scalar instanceof ViewMeasureScalarNode)) {
      scalars.set(name, scalar);
      continue;
    }
    // A measure the table cannot support is dropped, not thrown: the panels that
    // read it then fail on an unresolvable name while the rest of the frame
    // renders. `validateViewMeasures` reports the reason at author time, where
    // it is actionable — the same predicate decides both. The schema makes this
    // unreachable for a directly-declared table; it is a frame `with` or an
    // import folding a measure onto a plain table that lands here.
    if (!isMeasureLowerable(table, name, viewMeasureOf(scalar.measure))) {
      continue;
    }
    const definition = scalar.measure.body.measure;
    for (const [derived, expression, extras] of lowerMeasure(build, name, definition, table)) {
      if (derived === name) {
        scalars.set(
          name,
          new ViewExpressionScalarNode(
            {
              title: scalar.title,
              expression,
              derived: true,
              ...(scalar.format !== undefined ? { format: scalar.format } : {}),
              ...extras,
            },
            scalar.dialect,
          ),
        );
        continue;
      }
      // Shared helpers are emitted by every measure that needs them, with
      // identical text, and dedupe here. A helper colliding with an authored
      // scalar is what `isMeasureLowerable` rejected above.
      scalars.set(
        derived,
        new ViewExpressionScalarNode(
          {
            title: helperTitle(name, derived),
            expression,
            derived: true,
            internal: true,
            ...extras,
          },
          scalar.dialect,
        ),
      );
    }
  }
  return scalars;
}

/**
 * The dialect of ClickHouse views: the ClickHouse SQL dialect,
 * {@link lowerMeasures}, and the ClickHouse reads of a pending table.
 */
export const clickhouseViewDialect: ViewDialect = {
  query: clickhouseDialect,
  measures: lowerMeasures,
  pendingTables: clickhousePendingTables,
};

/**
 * The scalars one measure lowers to, as `name -> expression`, in emission
 * order. A reading may carry a window-free body, and a series hash the
 * expressions it determines (see `ViewExpressionScalarNode`).
 */
export type LoweredChain = ReadonlyArray<
  readonly [name: string, expression: QueryExpressionNode, extras?: LoweredExtras]
>;

type LoweredExtras = Pick<ViewExpressionScalarBody, 'wholePartitions' | 'determines'>;

/** A float literal written with its point, so `greatest` and `if` type as Float64. */
const ZERO = q.cached.number('0.');

/** The nanoseconds in a second. */
const SECOND_NANOS = q.cached.number('1e9');

const SERIES_KEY_IDENTIFIER = q.cached.ident(SERIES_KEY);
const SERIES_EPOCH_IDENTIFIER = q.cached.ident(SERIES_EPOCH);
const TIME_START_IDENTIFIER = q.cached.ident(TIME_START);

function call(
  build: QueryBuilder,
  name: string,
  ...args: QueryExpressionNode[]
): QueryExpressionNode {
  return build.call(name, args);
}

function and(
  build: QueryBuilder,
  left: QueryExpressionNode,
  right: QueryExpressionNode,
): QueryExpressionNode {
  return build.binary(left, { and: {} }, right);
}

/** `expression` lagged one row within `partition`, in the order of `timestamp`. */
function lag(
  build: QueryBuilder,
  expression: QueryExpressionNode,
  partition: string,
  timestamp: QueryExpressionNode,
): QueryExpressionNode {
  return build.over(
    build.aggregate('lagInFrame', { expressions: [expression] }),
    build.windowSpecification({
      partition_by: [build.ident(partition)],
      order_by: [build.sort(timestamp)],
    }),
  );
}

/**
 * The node of the measure's SQL field `field`. `isMeasureLowerable` has already
 * proved the measure declares it, so the throw is an invariant check — the
 * actionable message comes from `validateViewMeasures` at author time.
 */
function operand(
  name: string,
  measure: ViewMeasureDefinition,
  field: MeasureSQLField,
): QueryExpressionNode {
  const node = measure.operand(field);
  if (node === undefined) {
    throw new Error(`Measure "${name}" reached lowering without its "${field}"`);
  }
  return node;
}

function lowerMeasure(
  build: QueryBuilder,
  name: string,
  measure: ViewMeasureDefinition,
  ctx: MeasureLoweringTable,
): LoweredChain {
  const kind = fromExternalVariant(measure.definition);
  switch (kind.type) {
    case 'counter':
      return lowerCounter(build, name, kind.value, measure, ctx);
    case 'level':
      return lowerLevel(build, name, kind.value, measure, ctx);
    case 'rate':
      return lowerRate(build, name, kind.value, ctx);
    case 'sli':
      return [[name, lowerSLI(kind.value)]];
    case 'distribution':
      return lowerDistribution(build, name, kind.value, measure, ctx);
    case 'quantile':
      return lowerQuantile(build, name, kind.value);
    default:
      return lowerDistributionReading(build, name, kind.type, kind.value, ctx);
  }
}

/**
 * The series a sample belongs to. Bare — the measure's `where` is applied by the
 * aggregate's `-If` combinator instead of being masked into the key, so every
 * measure on the table partitions the same way.
 *
 * That is sound because a measure's `where` must be constant across a series
 * (see `MeasureSource.where`): the rows it excludes are whole series, which
 * simply do not appear in the reading, rather than holes inside a series that
 * would shift what `lagInFrame` calls the previous sample.
 */
function seriesKey(
  build: QueryBuilder,
  ctx: MeasureLoweringTable,
): readonly [string, QueryExpressionNode, { determines: QueryExpressionNode[] }] {
  return seriesHash(build, SERIES_KEY, [...requireTimeseries(ctx).identity], ctx);
}

/**
 * A series hash over `parts`. It determines the parts, so the compiler reads a
 * partition by the hash as a partition by the parts and a hash collision
 * merges two series (see {@link SERIES_HASH}). It also determines the
 * series' `descriptive` expressions, which the table declares constant within
 * a series without hashing them.
 */
function seriesHash(
  build: QueryBuilder,
  name: string,
  parts: QueryExpressionNode[],
  ctx: MeasureLoweringTable,
): readonly [string, QueryExpressionNode, { determines: QueryExpressionNode[] }] {
  const descriptive = requireTimeseries(ctx).descriptive ?? [];
  return [name, build.call(SERIES_HASH, parts), { determines: [...parts, ...descriptive] }];
}

/**
 * The partition a cumulative counter's lag runs over: the series **and its
 * accumulation epoch**, so a counter reset opens a new partition instead of
 * being clamped to a zero step, which loses everything accumulated since it.
 *
 * Epoch-keyed for `cumulative` only. A delta point advances its start every
 * sample (measured: 1.0 points per distinct start), so keying on it there would
 * put every row in its own partition.
 */
function partitionOf(temporality: MeasureTemporality, ctx: MeasureLoweringTable): string {
  return temporality === 'cumulative' && requireTimeseries(ctx).accumulationStart !== undefined
    ? SERIES_EPOCH
    : SERIES_KEY;
}

function prevTimeOf(temporality: MeasureTemporality, ctx: MeasureLoweringTable): string {
  return partitionOf(temporality, ctx) === SERIES_EPOCH ? EPOCH_PREV_TIME : SERIES_PREV_TIME;
}

/**
 * The scalars every measure that reads across a series' samples shares: the
 * series key, the epoch key where the table declares one, and the previous
 * sample's *time* — which lags the table's timestamp, not any measure's value,
 * so one definition serves every measure.
 */
function seriesWindow(
  build: QueryBuilder,
  temporality: MeasureTemporality,
  ctx: MeasureLoweringTable,
): LoweredChain {
  const timeseries = requireTimeseries(ctx);
  const timestamp = requireTimestamp(ctx);
  const partition = partitionOf(temporality, ctx);
  const chain: LoweredChain[number][] = [seriesKey(build, ctx)];
  if (partition === SERIES_EPOCH) {
    // `accumulationStart` is checked above by the `partition === SERIES_EPOCH`
    // guard: `partitionOf` returns SERIES_EPOCH only when the timeseries has an
    // accumulation start declared.
    chain.push(
      seriesHash(build, SERIES_EPOCH, [...timeseries.identity, timeseries.accumulationStart!], ctx),
    );
  }
  chain.push([
    prevTimeOf(temporality, ctx),
    lag(build, call(build, 'toNullable', timestamp), partition, timestamp),
  ]);
  return chain;
}

/**
 * What one row adds to its series' total: the rise since the previous sample,
 * clamped at zero so a counter reset costs only the step it spans.
 *
 * A series' first sample has no predecessor, and `ifNull(Prev, value)` makes it
 * contribute exactly zero. Reading it that way rather than filtering on
 * `isNotNull(Prev)` keeps the expression **non-nullable**: ClickHouse's `sum`
 * over a nullable argument returns NULL — not 0 — when it aggregates no rows,
 * which would then annihilate anything the reading is added to. The outer
 * `ifNull` closes the same hole for a `Nullable` value column, which `greatest`
 * would otherwise propagate.
 *
 * `toFloat64` is required, not cosmetic: `UInt64 - UInt64` (and `Int64`,
 * `UInt32`) yields `Int64`, and `greatest(0., <Int64>)` is `Illegal types
 * Float64 and Int64` — every query reading such a measure throws.
 */
function counterStep(
  build: QueryBuilder,
  of: string,
  value: QueryExpressionNode,
): QueryExpressionNode {
  const total = call(build, 'toFloat64', value);
  return call(
    build,
    'ifNull',
    call(
      build,
      'greatest',
      ZERO,
      build.binary(
        total,
        { subtract: {} },
        call(build, 'ifNull', build.ident(`${of}${PREV_SUFFIX}`), total),
      ),
    ),
    ZERO,
  );
}

/**
 * The seconds one row's step covers — the gap back to the previous sample of the
 * same series, and zero at the first sample of an epoch. Paired with
 * {@link counterStep} this is what lets a rate divide each series' rise by the
 * time that rise actually spans.
 *
 * `toDateTime64` normalises the table's timestamp, so a `DateTime` column works
 * as well as a `DateTime64` one (`toUnixTimestamp64Nano` rejects the former).
 */
function counterStepSeconds(
  build: QueryBuilder,
  temporality: MeasureTemporality,
  ctx: MeasureLoweringTable,
): QueryExpressionNode {
  const timestamp = requireTimestamp(ctx);
  const nanos = (time: QueryExpressionNode) =>
    call(build, 'toUnixTimestamp64Nano', call(build, 'toDateTime64', time, NANOSECOND_SCALE));
  const prev = call(build, 'ifNull', build.ident(prevTimeOf(temporality, ctx)), timestamp);
  return build.binary(
    build.binary(nanos(timestamp), { subtract: {} }, nanos(prev)),
    { divide: {} },
    SECOND_NANOS,
  );
}

/**
 * A cumulative counter reads as the sum of its per-sample increases. Taking the
 * increase against the previous sample of the *same* series is what makes it
 * exact per bucket: the step across a bucket boundary belongs to the bucket the
 * later sample lands in, where a per-bucket `max - min` would drop it entirely.
 *
 * Clamping at the sample is the correct level. `deltaSum` expresses the same
 * intent but is order-dependent, and therefore silently wrong under a parallel
 * GROUP BY.
 *
 * A delta counter is already the increment, so it needs no key and no window —
 * one `sumIf` over the raw rows, which is what a specialist would hand-write.
 *
 * TODO(grain-adaptive-delta): a query that does *not* bucket could take the
 * cheaper `max - min` per epoch instead — a hash aggregation rather than the
 * window's sort, measured 1.8x faster end to end on a three-quantile histogram
 * read (70 ms against 125 ms) with an identical reading. It is only equal
 * un-bucketed: summed over 10-minute buckets it read 4,552 against the
 * per-sample form's 4,562, because it drops every step that crosses a boundary.
 * The compiler can choose a `wholePartitions` body per query when each group
 * holds whole epochs (see {@link epochRate}). A counter's body would also
 * need the born-in-window credit. A cumulative `distribution` has the same
 * limitation.
 */
function lowerCounter(
  build: QueryBuilder,
  name: string,
  body: CounterMeasure,
  measure: ViewMeasureDefinition,
  ctx: MeasureLoweringTable,
): LoweredChain {
  const value = operand(name, measure, 'value');
  const where = measure.operand('where');
  if (body.temporality === 'delta') {
    return [[name, agg(build, 'sum', value, where)]];
  }

  const timestamp = requireTimestamp(ctx);
  const partition = partitionOf('cumulative', ctx);
  const start = requireTimeseries(ctx).accumulationStart;
  const terms: QueryExpressionNode[] = [agg(build, 'sum', counterStep(build, name, value), where)];
  // The first sample of an accumulation epoch has no predecessor to difference
  // against, and its value *is* the increase since that epoch began. Credit it
  // whenever the epoch began inside the window — which covers both a series born
  // there and a counter that reset there, since a reset starts a new epoch.
  // Gated on the previous *time* rather than the previous value, so a null
  // sample mid-series cannot be mistaken for the epoch starting over.
  if (start !== undefined) {
    const born = epochBornPredicate(build, prevTimeOf('cumulative', ctx), start);
    terms.push(agg(build, 'sum', value, where === undefined ? born : and(build, where, born)));
  }

  return [
    ...seriesWindow(build, 'cumulative', ctx),
    [`${name}${PREV_SUFFIX}`, lag(build, call(build, 'toNullable', value), partition, timestamp)],
    [name, terms.reduce((accumulator, term) => build.binary(accumulator, { add: {} }, term))],
  ];
}

/**
 * The predicate that fires exactly at an accumulation epoch's first sample:
 * no predecessor time, and the epoch's start is inside the query window
 * (`{_time_start}` is the window's lower bound as unix ms).
 */
function epochBornPredicate(
  build: QueryBuilder,
  prevTimeCol: string,
  accumulationStart: QueryExpressionNode,
): QueryExpressionNode {
  return and(
    build,
    call(build, 'isNull', build.ident(prevTimeCol)),
    build.binary(
      accumulationStart,
      { greater_than_or_equal: {} },
      call(build, 'fromUnixTimestamp64Milli', TIME_START_IDENTIFIER),
    ),
  );
}

/**
 * A level collapses each series to one reading and combines those across
 * series. When the two folds are the same associative-commutative one
 * (`sum`×`sum`, `max`×`max`, `min`×`min`) the series key is droppable: folding
 * per series and then across them equals folding over the rows at once, so the
 * measure is a single aggregate over the raw rows — no key column to
 * materialise, and no map.
 *
 * Otherwise the readings are materialised in a map keyed by series. The key is
 * the plain series — never the epoch — because a level is what the thing *was*,
 * and splitting a series at a reset would count each epoch's last reading as a
 * separate series.
 */
function lowerLevel(
  build: QueryBuilder,
  name: string,
  body: LevelMeasure,
  measure: ViewMeasureDefinition,
  ctx: MeasureLoweringTable,
): LoweredChain {
  const reduce = body.reduce ?? 'latest';
  const value = operand(name, measure, 'value');
  const where = measure.operand('where');

  if (levelFoldsDistribute(body)) {
    return [[name, agg(build, reduce, value, where)]];
  }

  // `latest` carries the sample time alongside the value so the tuple's max is
  // the newest reading; every other fold ranks the values directly.
  const perSeries =
    reduce === 'latest'
      ? agg(
          build,
          'maxMap',
          call(build, 'map', SERIES_KEY_IDENTIFIER, build.row([requireTimestamp(ctx), value])),
          where,
        )
      : agg(build, `${reduce}Map`, call(build, 'map', SERIES_KEY_IDENTIFIER, value), where);
  const readings =
    reduce === 'latest'
      ? build.call('arrayMap', [
          build.syntax.expression('x -> x.2'),
          build.call('mapValues', [perSeries]),
        ])
      : build.call('mapValues', [perSeries]);

  return [seriesKey(build, ctx), [name, build.call(COMBINE_FUNCTION[body.combine], [readings])]];
}

/**
 * A rate is **each series' own** rise divided by **its own** elapsed time, and
 * those per-series rates added up — not the group's total rise over the group's
 * total span.
 *
 * The distinction is the whole reason a rate needs more than a division. A group
 * almost always holds many series (every device, every process), and the two
 * quantities disagree twice over:
 *
 * - The rise a bucket counts includes the step *into* the bucket, so it spans
 *   one more sample interval than the samples inside the bucket do. Dividing by
 *   the inner span reports n/(n−1) — exactly double at the two-sample bucket a
 *   30s emitter and a 1-minute bucket produce.
 * - A series present for part of the group's span has its rise divided by the
 *   whole span, so it reads as low as its share of that span. Measured on live
 *   process data: 327 short-lived series merged under one process name read 7×
 *   low, and 339 read 40× low over an hour.
 *
 * Both go away by folding per series first. The per-series sums are materialised
 * as two maps over the same key, so the reading stays a single aggregate over
 * the raw rows — no second query level, and it still works in raw SQL.
 * `mapValues` of two maps built from the same rows are key-aligned, so the
 * elementwise divide pairs each series' rise with its own seconds; a series with
 * one sample contributes 0 rather than dividing by zero.
 *
 * The maps are keyed by series, not by epoch: a counter that reset mid-window is
 * still one series running at one rate, so its two epochs' rises and seconds
 * accumulate together rather than being averaged as two.
 */
function lowerRate(
  build: QueryBuilder,
  name: string,
  body: RateMeasure,
  ctx: MeasureLoweringTable,
): LoweredChain {
  const counter = counterDefinitionNamed(ctx.scalars, body.of);
  if (counter === undefined || !('counter' in counter.definition)) {
    throw new Error(`Rate "${name}" on "${ctx.name}" reached lowering without its counter`);
  }
  const { temporality } = counter.definition.counter;
  const value = operand(body.of, counter, 'value');
  const where = counter.operand('where');
  // A delta counter's samples are already increments, so its rise is the value
  // itself; a cumulative one's is the clamped step. Either way the seconds come
  // from the same per-series lag, which a delta counter does not otherwise need.
  //
  // Both arms drop the sample that has no predecessor. The numerator and the
  // denominator must exclude the same samples: `counterStepSeconds` is 0 there,
  // so counting that sample's value would divide n values by n-1 gaps — exactly
  // 2x at a two-sample bucket. The cumulative arm gets this from `ifNull(Prev,
  // value)`; the delta arm has to say it.
  //
  // A NULL delta sample adds no rise, but the gap back to it still counts as
  // elapsed time, as in the cumulative step. The `ifNull` also keeps the rise
  // non-nullable: `arraySum(arrayMap(...))` rejects `Nullable(Float64)` elements.
  const rise =
    temporality === 'delta'
      ? call(
          build,
          'if',
          call(build, 'isNull', build.ident(prevTimeOf('delta', ctx))),
          ZERO,
          call(build, 'ifNull', call(build, 'toFloat64', value), ZERO),
        )
      : counterStep(build, body.of, value);
  const perSeries = (row: QueryExpressionNode): QueryExpressionNode =>
    build.call('mapValues', [
      agg(build, 'sumMap', call(build, 'map', SERIES_KEY_IDENTIFIER, row), where),
    ]);

  const window: LoweredChain =
    temporality === 'delta'
      ? seriesWindow(build, 'delta', ctx)
      : [
          ...seriesWindow(build, 'cumulative', ctx),
          [
            `${body.of}${PREV_SUFFIX}`,
            lag(
              build,
              call(build, 'toNullable', value),
              partitionOf('cumulative', ctx),
              requireTimestamp(ctx),
            ),
          ],
        ];

  const reading = build.call('arraySum', [
    build.call('arrayMap', [
      build.syntax.expression(`${PER_SERIES_RATE} -> if(seconds > 0, rise / seconds, 0.)`),
      perSeries(rise),
      perSeries(counterStepSeconds(build, temporality, ctx)),
    ]),
  ]);
  const partition = partitionOf(temporality, ctx);
  return [
    ...window,
    temporality === 'cumulative' && partition === SERIES_EPOCH
      ? [
          name,
          reading,
          { wholePartitions: { expression: epochRate(build, counter, ctx), partition } },
        ]
      : [name, reading],
  ];
}

const PER_SERIES_RATE = '(rise, seconds)';

/**
 * The rate {@link lowerRate} reads, computed from each epoch's first and last
 * sample without a window function; the compiler uses it only when each query
 * group holds whole epochs (see `WholePartitionsBody`). It equals the per-step
 * form while a counter does not decrease within an epoch, and clamps a
 * decreasing epoch's net rise at zero. Rise and seconds are summed per series
 * before dividing, so a series that resets reads one rate across its epochs.
 * Both maps use the same rows and keys, so `mapValues` aligns them. A NULL
 * sample is skipped.
 */
function epochRate(
  build: QueryBuilder,
  counter: ViewMeasureDefinition,
  ctx: MeasureLoweringTable,
): QueryExpressionNode {
  const timestamp = requireTimestamp(ctx);
  const sample = operand('rate', counter, 'value');
  const value = call(build, 'toFloat64', sample);
  const notNull = call(build, 'isNotNull', sample);
  const counterWhere = counter.operand('where');
  const where = counterWhere === undefined ? notNull : and(build, counterWhere, notNull);
  const last = agg(
    build,
    'maxMap',
    call(
      build,
      'map',
      SERIES_EPOCH_IDENTIFIER,
      build.row([timestamp, value, SERIES_KEY_IDENTIFIER]),
    ),
    where,
  );
  const first = agg(
    build,
    'minMap',
    call(build, 'map', SERIES_EPOCH_IDENTIFIER, build.row([timestamp, value])),
    where,
  );
  const seconds =
    '(toUnixTimestamp64Nano(toDateTime64(__l.1, 9)) - toUnixTimestamp64Nano(toDateTime64(__f.1, 9))) / 1e9';
  const perSeries =
    `arrayReduce('sumMap', [arrayMap(__l -> __l.3, __last)], ` +
    `[arrayMap((__l, __f) -> greatest(0., __l.2 - __f.2), __last, __first)], ` +
    `[arrayMap((__l, __f) -> ${seconds}, __last, __first)])`;
  const rate = `arraySum(arrayMap(${PER_SERIES_RATE} -> if(seconds > 0, rise / seconds, 0.), __per.2, __per.3))`;
  return build.subscript(
    build.call('arrayMap', [
      build.syntax.expression(`(__last, __first) -> arrayMap(__per -> ${rate}, [${perSeries}])[1]`),
      build.call('array', [build.call('mapValues', [last])]),
      build.call('array', [build.call('mapValues', [first])]),
    ]),
    ONE,
  );
}

/**
 * A distribution folds its bucket arrays elementwise (`sumForEach`), which is
 * the counter's per-series delta applied to an array instead of a number: a
 * cumulative point's buckets are running totals, so what the window observed is
 * each bucket's rise since the previous sample of the same series.
 *
 * It emits no scalar of its own — a distribution is not a reading. What it emits
 * is the machinery its readings share, so a p50, a p95 and a p99 over one
 * distribution cost one fold rather than three.
 *
 * `Ladders` exists because `sumForEach` **pads** rather than refusing when the
 * arrays disagree in length: a `where` spanning two metrics silently sums a
 * 16-bucket ladder into a 23-bucket one. Counting the distinct ladders lets
 * {@link lowerQuantile} return NULL instead of a number that means nothing.
 */
function lowerDistribution(
  build: QueryBuilder,
  name: string,
  body: DistributionMeasure,
  measure: ViewMeasureDefinition,
  ctx: MeasureLoweringTable,
): LoweredChain {
  const cumulative = body.temporality === 'cumulative';
  const bucketsColumn = operand(name, measure, 'buckets');
  const sumColumn = measure.operand('sum');
  const where = measure.operand('where');
  const buckets = build.call('arrayMap', [
    build.syntax.expression('c -> toFloat64(c)'),
    bucketsColumn,
  ]);

  if (!cumulative) {
    // Delta buckets are already the window's own counts — no key, no window.
    return [
      ...distributionShared(build, name, measure),
      [`${name}${BUCKETS}`, agg(build, 'sumForEach', buckets, where)],
      ...distributionTotals(build, name),
      ...(sumColumn !== undefined
        ? [[`${name}${SUM}`, agg(build, 'sum', sumColumn, where)] as const]
        : []),
    ];
  }

  const timestamp = requireTimestamp(ctx);
  const partition = partitionOf('cumulative', ctx);
  const start = requireTimeseries(ctx).accumulationStart;
  const prev = build.ident(`${name}${PREV_SUFFIX}`);
  // The first sample of an epoch has no predecessor to difference against, and
  // its buckets *are* the counts since that epoch began — so credit them whole
  // when the epoch began inside the window, exactly as a counter does. Without a
  // `start` there is no way to tell that from an ordinary first sample, so the
  // step is zero there and the point contributes nothing.
  const born =
    start === undefined
      ? undefined
      : epochBornPredicate(build, prevTimeOf('cumulative', ctx), start);
  // `lagInFrame` on an array yields `[]` at the partition's first row, and
  // `arrayMap` over two arrays of different lengths throws — so the guard is
  // required, and it doubles as "first sample contributes 0".
  const step = build.call('arrayMap', [
    build.syntax.expression('(c, p) -> greatest(0., toFloat64(c) - toFloat64(p))'),
    bucketsColumn,
    call(
      build,
      'if',
      build.binary(
        call(build, 'length', prev),
        { equal: {} },
        call(build, 'length', bucketsColumn),
      ),
      prev,
      bucketsColumn,
    ),
  ]);
  const bucketsExpression = born === undefined ? step : call(build, 'if', born, buckets, step);

  return [
    ...seriesWindow(build, 'cumulative', ctx),
    ...distributionShared(build, name, measure),
    [`${name}${PREV_SUFFIX}`, lag(build, bucketsColumn, partition, timestamp)],
    [`${name}${BUCKETS}`, agg(build, 'sumForEach', bucketsExpression, where)],
    ...distributionTotals(build, name),
    ...(sumColumn !== undefined
      ? [
          [
            `${name}${SUM}${PREV_SUFFIX}`,
            lag(build, call(build, 'toNullable', sumColumn), partition, timestamp),
          ] as const,
          [
            `${name}${SUM}`,
            agg(build, 'sum', sumStep(build, name, sumColumn, born), where),
          ] as const,
        ]
      : []),
  ];
}

/**
 * The observations' total for one row, mirroring {@link counterStep} on a scalar
 * column — `toFloat64` included, because `greatest(0., <Int64>)` is `Illegal
 * types Float64 and Int64` and an integer `sum` column is otherwise legal.
 */
function sumStep(
  build: QueryBuilder,
  name: string,
  value: QueryExpressionNode,
  born: QueryExpressionNode | undefined,
): QueryExpressionNode {
  const total = call(build, 'toFloat64', value);
  const step = call(
    build,
    'ifNull',
    call(
      build,
      'greatest',
      ZERO,
      build.binary(
        total,
        { subtract: {} },
        call(build, 'ifNull', build.ident(`${name}${SUM}${PREV_SUFFIX}`), total),
      ),
    ),
    ZERO,
  );
  return born === undefined ? step : call(build, 'if', born, total, step);
}

/** The ladder itself, and how many distinct ones the predicate let through. */
function distributionShared(
  build: QueryBuilder,
  name: string,
  measure: ViewMeasureDefinition,
): LoweredChain {
  const bounds = operand(name, measure, 'bounds');
  const where = measure.operand('where');
  return [
    [`${name}${BOUNDS}`, agg(build, 'any', bounds, where)],
    [`${name}${LADDERS}`, agg(build, 'uniqExact', bounds, where)],
  ];
}

/** The folded buckets' grand total, which `observations` and `mean` both read. */
function distributionTotals(build: QueryBuilder, name: string): LoweredChain {
  return [[`${name}${TOTAL}`, call(build, 'arraySum', build.ident(`${name}${BUCKETS}`))]];
}

/** {@link quantileText} as the one scalar a quantile lowers to. */
function lowerQuantile(build: QueryBuilder, name: string, body: QuantileMeasure): LoweredChain {
  return [[name, build.valueExpression(quantileText(body))]];
}

/**
 * A quantile interpolated linearly inside the bucket it falls in — the same
 * approximation Prometheus makes, and never finer than the ladder.
 *
 * Three cases the arithmetic has to get right, all of them silent if missed:
 * nothing observed (NULL, not 0); the quantile landing in the overflow bucket
 * above the highest bound, which has no upper edge to interpolate to (the
 * highest bound, since nothing above it was recorded); and the first bucket,
 * whose lower edge is the ladder's own start rather than a previous bound.
 *
 * Written as SQL text: the expression reads the distribution's helper scalars
 * by name and binds the rest in lambdas, so it holds no authored node.
 */
export function quantileText(body: QuantileMeasure): string {
  const ladders = `${body.of}${LADDERS}`;
  // Bound names, not references. A `WITH` alias is re-expanded by the analyzer at
  // every mention, so naming `LBuckets` a dozen times re-plans the whole fold a
  // dozen times; a lambda parameter is bound once. See {@link bind}.
  const buckets = '__q_buckets';
  const bounds = '__q_bounds';
  const cumulative = '__q_cumulative';
  const index = '__q_index';

  const total = `arraySum(${buckets})`;
  const rank = `${body.at} * ${total}`;
  const lower = `if(${index} <= 1, 0., ${bounds}[${index} - 1])`;
  const upper = `if(${index} <= 1, ${bounds}[1], ${bounds}[${index}])`;
  const before = `if(${index} <= 1, 0., ${cumulative}[${index} - 1])`;

  const reading =
    `multiIf(${ladders} != 1, NULL, ${total} = 0, NULL, ${index} = 0, NULL, ` +
    // No ladder at all: one unbounded bucket, so nothing about where the
    // observations fell is recorded. `bounds[0]` would read 0 rather than
    // erroring, which is the wrong kind of answer.
    `length(${bounds}) = 0, NULL, ` +
    // The first bucket runs from -inf, so there is no lower edge to interpolate
    // from when its bound is at or below zero — the bound itself is the most
    // that can be claimed. (Prometheus makes the same call.)
    `${index} <= 1 AND ${bounds}[1] <= 0, ${bounds}[1], ` +
    // The overflow bucket is unbounded above, so the highest bound is the most
    // that can honestly be claimed.
    `${index} >= length(${buckets}), ${bounds}[length(${bounds})], ` +
    `${lower} + (${upper} - ${lower}) * (${rank} - ${before}) / nullif(${buckets}[${index}], 0))`;

  return bind(
    buckets,
    `${body.of}${BUCKETS}`,
    bind(
      bounds,
      `${body.of}${BOUNDS}`,
      bind(
        cumulative,
        `arrayCumSum(${buckets})`,
        bind(index, `arrayFirstIndex(__q -> __q >= ${rank}, ${cumulative})`, reading),
      ),
    ),
  );
}

/**
 * Name `value` as `param` for the duration of `body` — ClickHouse's "let".
 *
 * SQL has no local binding in an expression, and a `WITH` alias is not one: the
 * analyzer substitutes its text at every reference, so an expression naming one
 * a dozen times is planned a dozen times over. A lambda parameter *is* bound, and
 * `arrayMap` over a single-element array is the cheapest way to introduce one.
 *
 * Measured on a three-quantile read of 136k histogram rows: binding the bucket
 * array, its ladder, its cumulative sum and the found index cut planning from
 * 151 ms to 29 ms and execution from 140 ms to 72 ms, for identical readings.
 */
function bind(param: string, value: string, body: string): string {
  return `arrayMap(${param} -> ${body}, [${value}])[1]`;
}

/**
 * The statistics that read a distribution without touching its ladder, so all
 * four are exact rather than interpolated. `observations` folds the buckets —
 * which the OTel data model defines as summing to `Count`, verified equal on
 * live data — so it needs no column of its own.
 *
 * TODO(distribution-scalar-readings): folding the buckets to count them makes a
 * query that wants only `observations` and `mean` read the bucket arrays it has
 * no other use for. Measured on one GC panel (37 series, 6h): the same two
 * readings taken from the scalar `Count`/`Sum` columns cost 34 ms / 10.1 MB
 * against 89 ms / 13.1 MB for the array fold — so roughly 55 ms is avoidable
 * whenever no `quantile` is selected. An optional `count` on
 * {@link DistributionMeasure} would let `observations` and `mean` read scalars
 * and leave the arrays to the quantile, which the compiler already prunes
 * independently. Weigh that against the extra field: the buckets summing to the
 * count is a data-model guarantee, so `count` would be a performance hint
 * rather than new information, and a wrong one would be silent.
 */
function lowerDistributionReading(
  build: QueryBuilder,
  name: string,
  kind: string,
  body: DistributionReading,
  ctx: MeasureLoweringTable,
): LoweredChain {
  const distribution = distributionDefinitionNamed(ctx.scalars, body.of);
  if (distribution === undefined) {
    throw new Error(`Reading "${name}" on "${ctx.name}" reached lowering without its distribution`);
  }
  const observations = build.ident(`${body.of}${TOTAL}`);
  const where = distribution.operand('where');
  switch (kind) {
    case 'observations':
      return [[name, observations]];
    case 'mean':
      return [
        [
          name,
          build.binary(
            build.ident(`${body.of}${SUM}`),
            { divide: {} },
            call(build, 'nullif', observations, INTEGER_ZERO),
          ),
        ],
      ];
    case 'minimum':
      return [[name, agg(build, 'min', operand(name, distribution, 'min'), where)]];
    default:
      return [[name, agg(build, 'max', operand(name, distribution, 'max'), where)]];
  }
}

/**
 * An aggregate narrowed to the measure's rows. The `-If` combinator is what
 * replaced masking the predicate into the series key: it selects rows without
 * changing how they partition, which is what lets every measure on a table share
 * one window. Verified on `sumMap`/`maxMap`/`minMap` as well as `sum`, including
 * that an empty selection reads `0` (non-nullable) rather than NULL.
 *
 * Built as a {@link QueryAggregateCallNode} with a `filter` slot rather than a
 * text `-If`, so the view compiler reads the aggregate's filter directly for
 * narrowing analysis. The ClickHouse dialect prints the `filter` node as `-If`
 * verbatim (see the dialect's `aggregateCall` case).
 */
function agg(
  build: QueryBuilder,
  fn: string,
  expression: QueryExpressionNode,
  where: QueryExpressionNode | undefined,
): QueryExpressionNode {
  return build.aggregate(
    fn,
    { expressions: [expression] },
    where === undefined ? {} : { filter: where },
  );
}

/**
 * The table's sample shape and time column. `isMeasureLowerable` has already
 * proved both are present for every measure that reaches here, so the throw is
 * an invariant check, not a user-facing error — the actionable message comes
 * from `validateViewMeasures` at author time.
 */
function requireTimeseries(ctx: MeasureLoweringTable): ViewRelationTimeseries {
  if (ctx.timeseries === undefined) {
    throw new Error(`A measure on "${ctx.name}" reached lowering without a timeseries`);
  }
  return ctx.timeseries;
}

/** The table's timestamp node, embedded as authored in every lowered scalar that orders by time. */
function requireTimestamp(ctx: MeasureLoweringTable): QueryExpressionNode {
  if (ctx.timestamp === undefined) {
    throw new Error(`A measure on "${ctx.name}" reached lowering without a timestamp`);
  }
  return ctx.timestamp;
}

/** A helper scalar's title, so the catalog reads as the measure's machinery. */
function helperTitle(measure: string, derived: string): string {
  switch (derived) {
    case SERIES_KEY:
      return 'Series';
    case SERIES_EPOCH:
      return 'Series epoch';
    case SERIES_PREV_TIME:
    case EPOCH_PREV_TIME:
      return 'Previous sample time';
    default:
      return `${measure} · ${HELPER_SUFFIX_TITLE[derived.slice(measure.length)] ?? 'previous sample'}`;
  }
}

/** What a distribution's shared helpers hold, keyed by the suffix each carries. */
const HELPER_SUFFIX_TITLE: Record<string, string | undefined> = {
  [BUCKETS]: 'observations per bucket',
  [TOTAL]: 'observations',
  [BOUNDS]: 'bucket ladder',
  [LADDERS]: 'distinct ladders selected',
  [SUM]: 'observation total',
  [`${SUM}${PREV_SUFFIX}`]: 'previous observation total',
};
