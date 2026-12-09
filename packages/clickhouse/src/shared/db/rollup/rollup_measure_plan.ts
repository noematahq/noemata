import { UTC } from '@noemata/sql/query_literals.ts';
import type { ClickHouseExpression, ClickHouseNode } from '@noemata/clickhouse-sql/ast.ts';
import { viewMeasureOf } from '@noemata/frames-schema/view/measure/measure_node.ts';
import { scalarMeasure } from '@noemata/frames/shared/view/measure/measure_scalars.ts';
import {
  tableShape,
  isMeasureLowerable,
  type MeasureTable,
} from '@noemata/frames/shared/view/measure/validate_measures.ts';
import {
  isAggregateFunction,
  peelCombinator,
} from '@noemata/clickhouse-sql/aggregate_functions.ts';
import { SQLParseError } from '@noemata/clickhouse-sql/parse_error.ts';
import { textExpressionTree } from '@noemata/clickhouse-sql/syntax_trees.ts';
import { renderedExpression } from '@noemata/clickhouse-sql/rendered_expression.ts';
import { print } from '@noemata/clickhouse-sql/print.ts';
import { identifierName } from '@noemata/clickhouse-sql/text.ts';
import { transform, walk } from '@noemata/clickhouse-sql/traverse.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { q, type QueryExpressionNode, type QueryBuilder } from '@noemata/sql/query_node.ts';
import { queryInterval } from '@noemata/sql/query_interval.ts';
import type { TimeInterval } from '@noemata/std/timerange/timerange_types.ts';
import { definitionKey } from '@noemata/frames/shared/db/resources/definition_keys.ts';
import {
  TIME_BUCKET,
  TIME_END,
  TIME_GRAIN,
  TIME_INTERVAL,
  TIME_RANGE,
  TIME_START,
} from '@noemata/frames/shared/db/frame_runtime.ts';
import type {
  RollupLeaf,
  RollupMeasure,
  RollupState,
} from '@noemata/frames/shared/db/resources/rollup_shape.ts';
import {
  type ViewScalarNode,
  ViewMeasureScalarNode,
} from '@noemata/frames/shared/view/model/view_scalar_node.ts';
import type {
  CounterMeasure,
  DistributionMeasure,
  LevelMeasure,
  ViewMeasure,
} from '@noemata/frames-schema/view/measure/measure.ts';
import {
  BOUNDS,
  BUCKETS,
  LADDERS,
  levelFoldsDistribute,
  measureScalarNames,
  PREV,
  SUM,
  TOTAL,
} from '@noemata/frames/shared/view/measure/measure_requirements.ts';
import { stringify } from '@noemata/std/stringify.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import { lowerSLI } from '../query_compiler/lower_sli.ts';
import {
  COMBINE_FUNCTION,
  quantileText,
  SERIES_EPOCH,
  SERIES_HASH,
  SERIES_KEY,
} from '../query_compiler/lower_measures.ts';
import { floatSumState, floatSumWithout } from './rollup_float_sum.ts';
import {
  and,
  authored,
  call,
  expressionNode,
  expressionTree,
  ident,
  number,
  sql,
  tuple,
} from './rollup_sql.ts';

/** The column of a rollup holding each row's bucket start. */
export const ROLLUP_BUCKET = '_bucket';

/** The start of the UTC bucket of `grain` that `time` falls in, as a rollup stores it. */
export function rollupBucket(time: QueryExpressionNode, grain: TimeInterval): QueryExpressionNode {
  return q.uncached.call('toStartOfInterval', [time, queryInterval(grain), UTC]);
}

/**
 * How a stored column re-aggregates. A `simple` column holds a
 * `SimpleAggregateFunction` value of the named function; the other variants
 * hold an `AggregateFunction` state.
 */
export type RollupColumnMerge =
  | { simple: 'sum' | 'min' | 'max' | 'sumMap' | 'groupUniqArrayArray' }
  | { uniqCombined: Record<string, never> }
  | { quantileDD: { accuracy: number } }
  | { state: { function: StateFunction } };

/** The aggregates a rollup stores as their own partial state (see {@link planLeaf}). */
const STATE_FUNCTIONS = [
  'argMax',
  'argMin',
  'maxMap',
  'minMap',
  'sumMap',
  'any',
  'groupUniqArray',
] as const;

type StateFunction = (typeof STATE_FUNCTIONS)[number];

function isStateFunction(name: string): name is StateFunction {
  return STATE_FUNCTIONS.some((fn) => fn === name);
}

/** A stored column of a rollup and the expression that fills it from the source rows. */
export interface RollupColumn {
  name: string;
  /** The aggregate over the source rows of one bucket and dimension row. */
  insert: QueryExpressionNode;
  /** Aggregate state stored in this column. */
  rowState: QueryExpressionNode;
  merge: RollupColumnMerge;
}

/**
 * A scalar of the binding that reads a rollup: a row scalar over the rollup's
 * rows, or an aggregate over them.
 */
export interface RollupReadScalar {
  name: string;
  expression: QueryExpressionNode;
  /** An engine helper kept out of the table's schema, as the raw lowering marks its helpers. */
  internal: boolean;
}

/** The stored column a read reads for a planned column, as a syntax tree. */
type StoredColumn = (column: string) => ClickHouseExpression;

/** What a measure needs among the rollup's dimensions. */
export interface MeasureRequirements {
  /** The table's `timeseries.identity`: the measure folds per series. */
  series: boolean;
  /** The table's `timeseries.accumulationStart`: the measure differences a cumulative value within an epoch. */
  epoch: boolean;
}

/** How one measure or aggregate scalar is stored in a rollup and read back from it. */
export interface MeasurePlan {
  measure: RollupMeasure;
  columns: readonly RollupColumn[];
  /**
   * The scalars that read the measure back, in emission order; shared helpers
   * repeat across plans. `renames` maps a planned column to the stored column
   * that holds its state; a column it leaves out keeps its planned name.
   */
  read(renames: ReadonlyMap<string, string>): readonly RollupReadScalar[];
  requires: MeasureRequirements;
  /** Other scalars of the table the measure reads, which the rollup must store as well. */
  dependencies: readonly string[];
  /**
   * Leaf functions that ask for an exact answer the stored sketch cannot give,
   * such as `uniqExact` over a `uniqCombined` state. A declaration naming the
   * measure is refused with each function named (`clickhouseRollupShape`).
   */
  approximated: readonly string[];
}

/** A measure's plan, or the reason the rollup cannot store it. */
export type MeasurePlanResult = { plan: MeasurePlan } | { refused: string };

/** Names a scalar may read outside its aggregates because they are bound above the tables. */
const WINDOW_BINDINGS: ReadonlySet<string> = new Set([
  TIME_INTERVAL,
  TIME_START,
  TIME_END,
  TIME_RANGE,
  TIME_GRAIN,
]);

/**
 * Names bound by the query that reads a table: its time window, bucket, and
 * interval widths. A materialized view has no values for these names.
 */
export const QUERY_BOUND_NAMES: ReadonlySet<string> = new Set([...WINDOW_BINDINGS, TIME_BUCKET]);

/** Relative accuracy of a `quantileDD` sketch when the definition does not name one. */
const QUANTILE_ACCURACY = 0.01;

const UNIQ_FUNCTIONS: ReadonlySet<string> = new Set([
  'uniq',
  'uniqCombined',
  'uniqCombined64',
  'uniqHLL12',
  'uniqTheta',
]);
const EXACT_UNIQ_FUNCTIONS: ReadonlySet<string> = new Set(['uniqExact']);
const QUANTILE_FUNCTIONS: ReadonlySet<string> = new Set([
  'quantile',
  'quantileTDigest',
  'quantileBFloat16',
  'quantileDD',
  'median',
  'medianTDigest',
  'medianBFloat16',
  'medianDD',
]);
const EXACT_QUANTILE_FUNCTIONS: ReadonlySet<string> = new Set([
  'quantileExact',
  'quantileExactLow',
  'quantileExactHigh',
  'quantileExactExclusive',
  'quantileExactInclusive',
  'medianExact',
  'medianExactLow',
  'medianExactHigh',
]);

/**
 * How a rollup stores the scalar `name` of `binding` and reads it back, or the
 * reason it cannot: a measure by its kind, an aggregate scalar by the leaf
 * aggregates it combines. Requirements on the dimensions are reported, not
 * checked; the shape checks them against the declared dimensions.
 */
export function planRollupMeasure(
  build: QueryBuilder,
  name: string,
  binding: MeasureTable,
): MeasurePlanResult {
  const scalar = binding.scalars.get(name);
  if (scalar === undefined) {
    return { refused: `${name} is not a scalar of the table` };
  }
  if (scalar instanceof ViewMeasureScalarNode) {
    return planMeasure(build, name, viewMeasureOf(scalar.measure), binding);
  }
  return planExpression(build, name, scalar.expression, binding);
}

/** Plans an authored or lowered expression as a rollup measure. Refuses SQL the parser cannot read. */
function planExpression(
  build: QueryBuilder,
  name: string,
  expression: string | QueryExpressionNode,
  binding: MeasureTable,
): MeasurePlanResult {
  const unreadable = (text: string) => ({
    refused: `${name} is not an expression the rollup can read: ${text}`,
  });
  if (typeof expression !== 'string') {
    const rendered = renderedExpression(expression);
    return rendered.ast !== null
      ? planAggregate(build, name, rendered.ast, binding)
      : unreadable(rendered.sql);
  }
  try {
    return planAggregate(build, name, textExpressionTree(expression, build), binding);
  } catch (error) {
    if (!SQLParseError.is(error)) {
      throw error;
    }
    return unreadable(expression);
  }
}

/** The integer literals 0 to 4, which flags and tuple positions write. */
const INTEGERS = [0, 1, 2, 3, 4].map(number);

/** The integer literal `value`, which must be between 0 and 4. */
function integer(value: number): ClickHouseExpression {
  const literal = INTEGERS[value];
  if (literal === undefined) {
    throw new Error(`No integer literal for ${value}`);
  }
  return literal;
}

/** `0.`, the value that rows of other metrics store. */
const FLOAT_ZERO = number('0.');

const NULL: ClickHouseExpression = { null: {} };

/** Returns `timestamp` as Unix nanoseconds using UTC. */
function sampleTime(timestamp: ClickHouseExpression): ClickHouseExpression {
  return sql`toUnixTimestamp64Nano(toDateTime64(${timestamp}, 9, 'UTC'))`;
}

/** The value `column` holds at the 1-based position `index` of its tuple. */
function element(column: ClickHouseExpression, index: number): ClickHouseExpression {
  return call('tupleElement', [column, integer(index)]);
}

/**
 * Returns insert, aggregate-read, and single-row value expressions for a
 * `min` or `max`. Filtered inserts store `unselected` for nonmatching rows.
 * The aggregate read ignores those rows, and the `orNull` form returns `NULL`
 * when no row matches. The value expression reads the selected value from one
 * stored row.
 */
function flaggedExtreme(
  fn: 'min' | 'max',
  value: ClickHouseExpression,
  where: ClickHouseExpression | undefined,
  orNull: boolean,
  unselected: ClickHouseExpression,
): {
  insert: ClickHouseExpression;
  read: (column: ClickHouseExpression) => ClickHouseExpression;
  value: (column: ClickHouseExpression) => ClickHouseExpression;
} {
  const read = `${fn}${orNull ? 'OrNull' : ''}`;
  if (where === undefined) {
    return {
      insert: call(`${fn}SimpleState`, [value]),
      read: (column) => call(read, [column]),
      value: (column) => column,
    };
  }
  const [selected, other] = fn === 'min' ? [0, 1] : [1, 0];
  return {
    insert: sql`${fn}SimpleState(if(${where}, (${integer(selected)}, ${value}), (${integer(other)}, ${unselected})))`,
    read: (column) =>
      sql`${read}If(tupleElement(${column}, 2), tupleElement(${column}, 1) = ${integer(selected)})`,
    value: (column) => element(column, 2),
  };
}

/**
 * The first or last sample of each rollup row as a tuple of a selection flag,
 * the sample time, and `values`. The flag ranks selected samples first, so the
 * read tells a row with no selected sample by `tupleElement(…, 1)`.
 */
function sampleTuple(
  fn: 'min' | 'max',
  values: readonly ClickHouseExpression[],
  where: ClickHouseExpression | undefined,
  timestamp: ClickHouseExpression,
): ClickHouseExpression {
  const [selected, other] = fn === 'min' ? [0, 1] : [1, 0];
  const sample = (flag: number): ClickHouseExpression =>
    tuple([integer(flag), sampleTime(timestamp), ...values]);
  return where === undefined
    ? call(`${fn}SimpleState`, [sample(selected)])
    : call(`${fn}SimpleState`, [call('if', [where, sample(selected), sample(other)])]);
}

/** `sum` of `value` over the selected rows, as a `SimpleAggregateFunction(sum, …)` value. */
function storedSum(
  value: ClickHouseExpression,
  where: ClickHouseExpression | undefined,
): ClickHouseExpression {
  return where === undefined
    ? call('sumSimpleState', [value])
    : call('sumSimpleStateIf', [value, where]);
}

/** `toUInt64(1)`, the value a stored count sums. */
const ONE = sql`toUInt64(1)`;

function column(
  build: QueryBuilder,
  name: string,
  insert: ClickHouseExpression,
  merge: RollupColumnMerge,
): RollupColumn {
  const node = expressionNode(build, insert);
  return { name, insert: node, rowState: node, merge };
}

function readScalar(
  build: QueryBuilder,
  name: string,
  expression: ClickHouseExpression,
  internal = true,
): RollupReadScalar {
  return { name, expression: expressionNode(build, expression), internal };
}

/**
 * The reads `build` writes over the stored columns `renames` names. The reads
 * over the planned names, which most rollups store, are built once.
 */
function storedReads(build: (column: StoredColumn) => RollupReadScalar[]): MeasurePlan['read'] {
  let planned: readonly RollupReadScalar[] | undefined;
  return (renames) => {
    if (renames.entries().every(([from, to]) => from === to)) {
      return (planned ??= build(ident));
    }
    return build((column) => ident(renames.get(column) ?? column));
  };
}

function measurePlan(
  measure: RollupMeasure,
  columns: RollupColumn[],
  read: (column: StoredColumn) => RollupReadScalar[],
  requires: MeasureRequirements,
  dependencies: string[] = [],
): MeasurePlanResult {
  return {
    plan: {
      measure,
      columns,
      read: storedReads(read),
      requires,
      dependencies,
      approximated: [],
    },
  };
}

function leaf(fn: string, state: RollupState): RollupLeaf {
  return { function: fn, state };
}

/** The measure-shape facts `measureScalarNames` reads off the table. */
function scalarNames(name: string, measure: ViewMeasure, binding: MeasureTable): string[] {
  return measureScalarNames(name, measure, tableShape(binding));
}

/**
 * A key of a measure's definition. A per-series measure reads the table's
 * identity and epoch column, so those are part of what it means. The series
 * fields enter as structural keys, so a change of spelling that reads the same
 * expression keeps the installed rollup.
 */
function measureDefinition(measure: ViewMeasure, binding: MeasureTable, series: boolean): string {
  const key = (node: QueryExpressionNode) => definitionKey(node, clickhouseDialect);
  return stringify({
    measure,
    ...(series
      ? {
          identity: binding.timeseries?.identity.map(key) ?? null,
          start:
            binding.timeseries?.accumulationStart === undefined
              ? null
              : key(binding.timeseries.accumulationStart),
          timestamp: binding.timestamp === undefined ? null : key(binding.timestamp),
        }
      : {}),
  });
}

function planMeasure(
  build: QueryBuilder,
  name: string,
  measure: ViewMeasure,
  binding: MeasureTable,
): MeasurePlanResult {
  const kind = fromExternalVariant(measure);
  switch (kind.type) {
    case 'counter':
      return planCounter(build, name, kind.value, measure, binding);
    case 'level':
      return planLevel(build, name, kind.value, measure, binding);
    case 'distribution':
      return planDistribution(build, name, kind.value, measure, binding);
    case 'rate':
      return planRate(build, name, kind.value.of, measure, binding);
    case 'sli':
      return isMeasureLowerable(binding, name, measure)
        ? planExpression(build, name, lowerSLI(kind.value), binding)
        : { refused: `${name} requires two lowerable counter measures on the same table` };
    default:
      return planReading(build, name, kind.type, kind.value.of, measure, binding);
  }
}

/** An authored measure field as a syntax tree, or `undefined` when the field is not set. */
function field(build: QueryBuilder, text: string | undefined): ClickHouseExpression | undefined {
  return text === undefined ? undefined : authored(build, text);
}

/** The table's `accumulation_start` as a syntax tree, if it declares one. */
function accumulationStart(binding: MeasureTable): ClickHouseExpression | undefined {
  const start = binding.timeseries?.accumulationStart;
  return start === undefined ? undefined : expressionTree(start);
}

function requireTimestamp(
  name: string,
  binding: MeasureTable,
): ClickHouseExpression | { refused: string } {
  return binding.timestamp === undefined
    ? { refused: `${name} orders samples by time, and the table declares no timestamp` }
    : expressionTree(binding.timestamp);
}

function planCounter(
  build: QueryBuilder,
  name: string,
  body: CounterMeasure,
  measure: ViewMeasure,
  binding: MeasureTable,
): MeasurePlanResult {
  const names = scalarNames(name, measure, binding);
  const where = field(build, body.where);
  if (body.temporality === 'delta') {
    const stored = `${name}__sum`;
    return measurePlan(
      {
        definition: measureDefinition(measure, binding, false),
        leaves: [leaf('counter', 'sum')],
        exact: true,
        names,
      },
      [column(build, stored, storedSum(authored(build, body.value), where), { simple: 'sum' })],
      (c) => [readScalar(build, name, call('sum', [c(stored)]), false)],
      { series: false, epoch: false },
    );
  }
  const timestamp = requireTimestamp(name, binding);
  if ('refused' in timestamp) {
    return timestamp;
  }
  const start = accumulationStart(binding);
  if (
    start === undefined &&
    (binding.timeseries === undefined || body.monotonic !== true || body.nullable !== false)
  ) {
    return {
      refused:
        `${name} is a cumulative counter, and the table declares no accumulation start: ` +
        'epoch-free rollups require a series identity, monotonic: true and nullable: false',
    };
  }
  const epoch = start !== undefined;
  const first = `${name}__first`;
  const last = `${name}__last`;
  const highest = `${name}__max`;
  const lowest = `${name}__min`;
  const prev = ident(`${name}${PREV}`);
  const value = call('toFloat64', [authored(build, body.value)]);
  // Rows of other metrics store 0, which compresses better than their values.
  const max = flaggedExtreme('max', value, where, false, FLOAT_ZERO);
  const min = flaggedExtreme('min', value, where, false, FLOAT_ZERO);
  return measurePlan(
    {
      definition: measureDefinition(measure, binding, true),
      leaves: [leaf('counter', 'series')],
      exact: true,
      names,
    },
    [
      column(build, first, sampleTuple('min', [value], where, timestamp), { simple: 'min' }),
      column(build, last, sampleTuple('max', [value], where, timestamp), { simple: 'max' }),
      ...(epoch
        ? [
            column(build, highest, max.insert, { simple: 'max' }),
            column(build, lowest, min.insert, { simple: 'min' }),
          ]
        : []),
    ],
    (c) => {
      const selected = sql`tupleElement(${c(last)}, 1) = 1`;
      const [firstValue, lastValue] = [element(c(first), 3), element(c(last), 3)];
      return [
        epoch ? epochKey(build, binding) : seriesKey(build, binding),
        readScalar(
          build,
          `${name}${PREV}`,
          precedingLast(c(last), c(first), epoch ? SERIES_EPOCH : SERIES_KEY),
        ),
        readScalar(
          build,
          name,
          epoch
            ? sql`sumIf(${counterRise(prev, firstValue, lastValue, max.value(c(highest)), min.value(c(lowest)))}, ${selected}) + sumIf(${firstValue}, ${and([selected, born(prev, start!)])})`
            : sql`sumIf(greatest(0., ${lastValue} - if(tupleElement(${prev}, 1) = 1, tupleElement(${prev}, 3), ${firstValue})), ${selected})`,
          false,
        ),
      ];
    },
    { series: true, epoch },
  );
}

/**
 * Whether the preceding sample of `prev` is absent and the epoch at `start`
 * began inside the query's window: the row's first sample counts in full.
 */
function born(prev: ClickHouseExpression, start: ClickHouseExpression): ClickHouseExpression {
  return sql`tupleElement(${prev}, 1) = 0 AND ${start} >= fromUnixTimestamp64Milli(${ident(TIME_START)})`;
}

/**
 * Returns the counter rise represented by one rollup row. The expression
 * adds the positive step from the preceding row's last sample to this row's
 * first, the rise from the first value to the maximum, and, after a drop below
 * the first value, the rise from the minimum to the last value. It matches the
 * raw per-sample sum when the row contains at most one drop, the drop falls
 * below the first value, and later samples stay below the earlier maximum.
 */
function counterRise(
  prev: ClickHouseExpression,
  first: ClickHouseExpression,
  last: ClickHouseExpression,
  max: ClickHouseExpression,
  min: ClickHouseExpression,
): ClickHouseExpression {
  return sql`if(tupleElement(${prev}, 1) = 1, greatest(0., ${first} - tupleElement(${prev}, 3)), 0.) + (${max} - ${first}) + if(${min} < ${first} AND ${last} < ${max}, ${last} - ${min}, 0.)`;
}

/** The series-and-epoch key a cumulative read partitions its rows by. */
function epochKey(build: QueryBuilder, binding: MeasureTable): RollupReadScalar {
  const timeseries = binding.timeseries!;
  const parts = [...timeseries.identity, timeseries.accumulationStart!].map(expressionTree);
  return readScalar(build, SERIES_EPOCH, call(SERIES_HASH, parts));
}

function seriesKey(build: QueryBuilder, binding: MeasureTable): RollupReadScalar {
  return readScalar(
    build,
    SERIES_KEY,
    call(SERIES_HASH, binding.timeseries!.identity.map(expressionTree)),
  );
}

/**
 * The latest selected sample of the rows of the same series and epoch before
 * this one, ordered by bucket and then by first sample. A row that has none
 * reads the tuple's default, whose flag is 0.
 *
 * For a value that only rises within an epoch, adding each row's rise over
 * this sample (or over its own first sample, when it has none) counts every
 * step once, even when several partial rows of one bucket have not merged yet.
 */
function precedingLast(
  last: ClickHouseExpression,
  first: ClickHouseExpression,
  partition = SERIES_EPOCH,
): ClickHouseExpression {
  return sql`max(${last}) OVER (PARTITION BY ${ident(partition)} ORDER BY ${ident(ROLLUP_BUCKET)}, ${first} ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING)`;
}

/** Reads per-series rates from counter states and the sample times delimiting each row. */
function planRate(
  build: QueryBuilder,
  name: string,
  of: string,
  measure: ViewMeasure,
  binding: MeasureTable,
): MeasurePlanResult {
  const target = scalarMeasure(binding.scalars.get(of));
  if (target === undefined || !('counter' in target)) {
    return { refused: `${name} reads ${of}, which is not a counter of the table` };
  }
  const timestamp = requireTimestamp(name, binding);
  if ('refused' in timestamp) {
    return timestamp;
  }
  const counter = target.counter;
  if (counter.nullable !== false) {
    return { refused: `${name} requires ${of} to declare nullable: false for a rollup rate` };
  }
  if (counter.temporality === 'cumulative' && counter.monotonic !== true) {
    return {
      refused: `${name} requires ${of} to declare monotonic: true within each accumulation epoch for a rollup rate`,
    };
  }
  const planned = planCounter(build, of, counter, target, binding);
  if ('refused' in planned) {
    return planned;
  }
  const cumulative = counter.temporality === 'cumulative';
  const first = `${of}__first`;
  const last = `${of}__last`;
  const prev = ident(`${of}${PREV}`);
  const sum = `${of}__rate_sum`;
  const where = field(build, counter.where);
  // The measure's non-null contract also permits a Nullable physical column.
  const value = sql`assumeNotNull(toFloat64(${authored(build, counter.value)}))`;
  // The previous sample time of one counter's series; each rate over another counter reads its own.
  const prevTimeName = `${of}__series_prev_time`;
  const prevTime = ident(prevTimeName);
  return measurePlan(
    {
      definition: stringify({
        reading: measure,
        counter: measureDefinition(target, binding, true),
      }),
      leaves: [leaf('rate', 'series')],
      exact: true,
      names: scalarNames(name, measure, binding),
    },
    cumulative
      ? []
      : [
          column(build, first, sampleTuple('min', [value], where, timestamp), { simple: 'min' }),
          column(build, last, sampleTuple('max', [value], where, timestamp), { simple: 'max' }),
          column(build, sum, floatSumState(value, where), { simple: 'sumMap' }),
        ],
    (c) => {
      const firstTime = element(c(first), 2);
      const lastTime = element(c(last), 2);
      const firstValue = sql`assumeNotNull(tupleElement(${c(first)}, 3))`;
      const lastValue = sql`assumeNotNull(tupleElement(${c(last)}, 3))`;
      const hasPrevious = cumulative
        ? sql`tupleElement(${prev}, 1) = 1`
        : sql`isNotNull(${prevTime})`;
      const previousTime = cumulative ? element(prev, 2) : call('ifNull', [prevTime, firstTime]);
      const rise = cumulative
        ? sql`greatest(0., ${lastValue} - if(${hasPrevious}, assumeNotNull(tupleElement(${prev}, 3)), ${firstValue}))`
        : floatSumWithout(c(sum), call('if', [hasPrevious, FLOAT_ZERO, firstValue]));
      // Overlapping partial rows contribute only the sample span not covered by preceding rows.
      const seconds = sql`greatest(0., (${lastTime} - if(${hasPrevious}, ${previousTime}, ${firstTime})) / 1e9)`;
      const selected = sql`tupleElement(${c(last)}, 1) = 1`;
      const perSeries = (series: ClickHouseExpression) =>
        sql`mapValues(sumMapIf(map(${ident(SERIES_KEY)}, ${series}), ${selected}))`;
      return [
        seriesKey(build, binding),
        ...(cumulative
          ? []
          : [
              readScalar(
                build,
                prevTimeName,
                sql`maxOrNull(${lastTime}) OVER (PARTITION BY ${ident(SERIES_KEY)} ORDER BY ${ident(ROLLUP_BUCKET)}, ${firstTime} ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING)`,
              ),
            ]),
        readScalar(
          build,
          name,
          sql`arraySum(arrayMap((rise, seconds) -> if(seconds > 0, rise / seconds, 0.), ${perSeries(rise)}, ${perSeries(seconds)}))`,
          false,
        ),
      ];
    },
    { series: true, epoch: planned.plan.requires.epoch },
    cumulative ? [of] : [],
  );
}

function planLevel(
  build: QueryBuilder,
  name: string,
  body: LevelMeasure,
  measure: ViewMeasure,
  binding: MeasureTable,
): MeasurePlanResult {
  const names = scalarNames(name, measure, binding);
  const reduce = body.reduce ?? 'latest';
  const value = authored(build, body.value);
  const where = field(build, body.where);
  if (levelFoldsDistribute(body)) {
    const definition = measureDefinition(measure, binding, false);
    if (reduce === 'sum') {
      const stored = `${name}__sum`;
      return measurePlan(
        { definition, leaves: [leaf('level', 'sum')], exact: true, names },
        [column(build, stored, storedSum(value, where), { simple: 'sum' })],
        (c) => [readScalar(build, name, call('sum', [c(stored)]), false)],
        { series: false, epoch: false },
      );
    }
    const fn = reduce === 'min' ? 'min' : 'max';
    const stored = `${name}__${fn}`;
    const extreme = flaggedExtreme(fn, value, where, false, value);
    return measurePlan(
      { definition, leaves: [leaf('level', fn)], exact: true, names },
      [column(build, stored, extreme.insert, { simple: fn })],
      (c) => [readScalar(build, name, extreme.read(c(stored)), false)],
      { series: false, epoch: false },
    );
  }

  const definition = measureDefinition(measure, binding, true);
  const combine = COMBINE_FUNCTION[body.combine];
  const key = seriesKey(build, binding);
  const series = ident(SERIES_KEY);
  if (reduce === 'latest') {
    const timestamp = requireTimestamp(name, binding);
    if ('refused' in timestamp) {
      return timestamp;
    }
    const last = `${name}__last`;
    return measurePlan(
      { definition, leaves: [leaf('level', 'series')], exact: true, names },
      [column(build, last, sampleTuple('max', [value], where, timestamp), { simple: 'max' })],
      (c) => [
        key,
        readScalar(
          build,
          name,
          sql`${combine}(arrayMap(__s -> tupleElement(__s, 2), mapValues(maxMapIf(map(${series}, (tupleElement(${c(last)}, 2), tupleElement(${c(last)}, 3))), tupleElement(${c(last)}, 1) = 1))))`,
          false,
        ),
      ],
      { series: true, epoch: false },
    );
  }
  if (reduce === 'avg' || reduce === 'sum') {
    const sum = `${name}__sum`;
    const samples = `${name}__samples`;
    return measurePlan(
      { definition, leaves: [leaf('level', 'series')], exact: true, names },
      [
        column(build, sum, storedSum(value, where), { simple: 'sum' }),
        column(build, samples, storedSum(ONE, where), { simple: 'sum' }),
      ],
      (c) => {
        const perSeries = (stored: string) =>
          sql`mapValues(sumMapIf(map(${series}, ${c(stored)}), ${c(samples)} > 0))`;
        return [
          key,
          readScalar(
            build,
            name,
            reduce === 'avg'
              ? sql`${combine}(arrayMap((__s, __n) -> __s / __n, ${perSeries(sum)}, ${perSeries(samples)}))`
              : call(combine, [perSeries(sum)]),
            false,
          ),
        ];
      },
      { series: true, epoch: false },
    );
  }
  const fn = reduce === 'min' ? 'min' : 'max';
  const stored = `${name}__${fn}`;
  const selected = integer(fn === 'min' ? 0 : 1);
  const insert =
    where === undefined
      ? call(`${fn}SimpleState`, [tuple([selected, value])])
      : flaggedExtreme(fn, value, where, false, value).insert;
  return measurePlan(
    { definition, leaves: [leaf('level', 'series')], exact: true, names },
    [column(build, stored, insert, { simple: fn })],
    (c) => [
      key,
      readScalar(
        build,
        name,
        sql`${combine}(mapValues(${fn}MapIf(map(${series}, tupleElement(${c(stored)}, 2)), tupleElement(${c(stored)}, 1) = ${selected})))`,
        false,
      ),
    ],
    { series: true, epoch: false },
  );
}

function planDistribution(
  build: QueryBuilder,
  name: string,
  body: DistributionMeasure,
  measure: ViewMeasure,
  binding: MeasureTable,
): MeasurePlanResult {
  const cumulative = body.temporality === 'cumulative';
  const names = scalarNames(name, measure, binding);
  const where = field(build, body.where);
  const authoredBuckets = authored(build, body.buckets);
  const ladders = `${name}__ladders`;
  const columns: RollupColumn[] = [
    column(
      build,
      ladders,
      groupUniqArrays({ array: { items: [authored(build, body.bounds)] } }, where),
      {
        simple: 'groupUniqArrayArray',
      },
    ),
  ];
  for (const bound of ['min', 'max'] as const) {
    const value = field(build, body[bound]);
    if (value !== undefined) {
      columns.push(
        column(
          build,
          `${name}__${bound}`,
          flaggedExtreme(bound, value, where, false, value).insert,
          {
            simple: bound,
          },
        ),
      );
    }
  }
  const shared = (c: StoredColumn): RollupReadScalar[] => [
    readScalar(build, `${name}${BOUNDS}`, sql`arrayElement(groupUniqArrayArray(${c(ladders)}), 1)`),
    readScalar(build, `${name}${LADDERS}`, sql`length(groupUniqArrayArray(${c(ladders)}))`),
  ];
  const buckets = sql`arrayMap(__c -> toFloat64(__c), ${authoredBuckets})`;
  const sumValue = field(build, body.sum);

  if (!cumulative) {
    const stored = `${name}__buckets`;
    const sum = `${name}__sum`;
    const map = sql`mapFromArrays(range(length(${authoredBuckets})), ${buckets})`;
    columns.push(
      column(
        build,
        stored,
        where === undefined
          ? call('sumMapSimpleState', [map])
          : call('sumMapSimpleStateIf', [map, where]),
        { simple: 'sumMap' },
      ),
    );
    if (sumValue !== undefined) {
      columns.push(column(build, sum, storedSum(sumValue, where), { simple: 'sum' }));
    }
    return measurePlan(
      {
        definition: measureDefinition(measure, binding, false),
        leaves: [leaf('distribution', 'buckets')],
        exact: true,
        names,
      },
      columns,
      (c) => [
        ...shared(c),
        readScalar(build, `${name}${BUCKETS}`, sql`sumForEach(mapValues(${c(stored)}))`),
        readScalar(build, `${name}${TOTAL}`, call('arraySum', [ident(`${name}${BUCKETS}`)])),
        ...(sumValue !== undefined
          ? [readScalar(build, `${name}${SUM}`, call('sum', [c(sum)]))]
          : []),
      ],
      { series: false, epoch: false },
    );
  }

  const timestamp = requireTimestamp(name, binding);
  if ('refused' in timestamp) {
    return timestamp;
  }
  const start = accumulationStart(binding);
  if (start === undefined) {
    return {
      refused:
        `${name} is a cumulative distribution, and the table declares no accumulation start: ` +
        'a reset inside a rollup bucket could not be told from a rise',
    };
  }
  const first = `${name}__first`;
  const last = `${name}__last`;
  const prev = ident(`${name}${PREV}`);
  const values = [buckets, ...(sumValue !== undefined ? [call('toFloat64', [sumValue])] : [])];
  columns.push(
    column(build, first, sampleTuple('min', values, where, timestamp), { simple: 'min' }),
    column(build, last, sampleTuple('max', values, where, timestamp), { simple: 'max' }),
  );
  return measurePlan(
    {
      definition: measureDefinition(measure, binding, true),
      leaves: [leaf('distribution', 'series')],
      exact: true,
      names,
    },
    columns,
    (c) => {
      const selected = sql`tupleElement(${c(last)}, 1) = 1`;
      const baseline = (index: number) =>
        sql`if(tupleElement(${prev}, 1) = 1, tupleElement(${prev}, ${integer(index)}), tupleElement(${c(first)}, ${integer(index)}))`;
      const lastBuckets = element(c(last), 3);
      // A ladder that changed between the baseline and this row has nothing to
      // difference against, so the row steps from itself and adds nothing, as the
      // raw lowering does for a sample whose predecessor has another length.
      const step = sql`arrayMap((__c, __p) -> greatest(0., __c - __p), ${lastBuckets}, if(length(${baseline(3)}) = length(${lastBuckets}), ${baseline(3)}, ${lastBuckets}))`;
      return [
        epochKey(build, binding),
        readScalar(build, `${name}${PREV}`, precedingLast(c(last), c(first))),
        ...shared(c),
        readScalar(
          build,
          `${name}${BUCKETS}`,
          sql`sumForEachIf(if(${born(prev, start)}, ${lastBuckets}, ${step}), ${selected})`,
        ),
        readScalar(build, `${name}${TOTAL}`, call('arraySum', [ident(`${name}${BUCKETS}`)])),
        ...(sumValue !== undefined
          ? [
              readScalar(
                build,
                `${name}${SUM}`,
                sql`sumIf(if(${born(prev, start)}, tupleElement(${c(last)}, 4), greatest(0., tupleElement(${c(last)}, 4) - ${baseline(4)})), ${selected})`,
              ),
            ]
          : []),
      ];
    },
    { series: true, epoch: true },
  );
}

/** The distinct arrays of `arrays`, over the selected rows. */
function groupUniqArrays(
  arrays: ClickHouseExpression,
  where: ClickHouseExpression | undefined,
): ClickHouseExpression {
  return where === undefined
    ? call('groupUniqArrayArraySimpleState', [arrays])
    : call('groupUniqArrayArraySimpleStateIf', [arrays, where]);
}

/** A reading of a distribution: it stores nothing of its own and reads its distribution's columns. */
function planReading(
  build: QueryBuilder,
  name: string,
  kind: string,
  of: string,
  measure: ViewMeasure,
  binding: MeasureTable,
): MeasurePlanResult {
  const target = scalarMeasure(binding.scalars.get(of));
  if (target === undefined || !('distribution' in target)) {
    return { refused: `${name} reads ${of}, which is not a distribution of the table` };
  }
  const distribution = target.distribution;
  const series = distribution.temporality === 'cumulative';
  const definition = stringify({
    reading: measure,
    distribution: measureDefinition(target, binding, series),
  });
  const names = [name, ...scalarNames(of, target, binding)];
  const reading = (expression: (c: StoredColumn) => ClickHouseExpression): MeasurePlanResult =>
    measurePlan(
      { definition, leaves: [leaf(kind, 'buckets')], exact: true, names },
      [],
      (c) => [readScalar(build, name, expression(c), false)],
      { series: false, epoch: false },
      [of],
    );
  switch (kind) {
    case 'quantile': {
      if (!('quantile' in measure)) {
        return { refused: `${name} is not a quantile` };
      }
      // The quantile reading is the raw lowering's text; it reads no stored column.
      const quantile = authored(build, quantileText(measure.quantile));
      return reading(() => quantile);
    }
    case 'observations':
      return reading(() => ident(`${of}${TOTAL}`));
    case 'mean':
      return distribution.sum === undefined
        ? { refused: `${name} is a mean, and ${of} declares no sum` }
        : reading(() => sql`${ident(`${of}${SUM}`)} / nullif(${ident(`${of}${TOTAL}`)}, 0)`);
    default: {
      const bound = kind === 'minimum' ? 'min' : 'max';
      const value = field(build, distribution[bound]);
      if (value === undefined) {
        return { refused: `${name} reads ${of}'s ${bound}, which it does not declare` };
      }
      const extreme = flaggedExtreme(bound, value, field(build, distribution.where), false, value);
      return reading((c) => extreme.read(c(`${of}__${bound}`)));
    }
  }
}

/** `isNotNull(value)`, and `where` when there is one: the rows a `count(value)` counts. */
function notNullAnd(
  value: ClickHouseExpression,
  where: ClickHouseExpression | undefined,
): ClickHouseExpression {
  const present = call('isNotNull', [value]);
  return where === undefined ? present : and([present, where]);
}

/** One aggregate call of an aggregate scalar and how the rollup stores it. */
interface LeafPlan {
  leaf: RollupLeaf;
  columns: RollupColumn[];
  read: (c: StoredColumn) => ClickHouseExpression;
  /** Set when the leaf asks for an exact answer the stored sketch cannot give. */
  approximated: boolean;
}

/** Plans a parsed aggregate expression as a rollup measure. */
export function planAggregate(
  build: QueryBuilder,
  name: string,
  parsed: ClickHouseExpression,
  binding: MeasureTable,
): MeasurePlanResult {
  const leaves: LeafPlan[] = [];
  // Maps each planned aggregate call to its rollup read.
  const leafReads = new Map<ClickHouseNode, LeafPlan['read']>();
  const dependencies = new Set<string>();
  let refusal: string | undefined;
  walk(parsed, (node) => {
    if (refusal !== undefined) {
      return false;
    }
    // Subqueries keep their own table references and aggregate calls.
    if ('select' in node || 'set_operation' in node) {
      return false;
    }
    if ('call' in node && node.call.over !== undefined) {
      refusal = `${name} evaluates a window function, which a rollup cannot store`;
      return false;
    }
    if ('call' in node && isAggregateFunction(node.call.name)) {
      const planned = planLeaf(build, `${name}__${leaves.length}`, node);
      if ('refused' in planned) {
        refusal = `${name}: ${planned.refused}`;
      } else {
        leaves.push(planned);
        leafReads.set(node, planned.read);
      }
      return false;
    }
    if ('identifier' in node) {
      const reference = identifierName(node.identifier);
      if (reference === undefined || WINDOW_BINDINGS.has(reference)) {
        return false;
      }
      const target = binding.scalars.get(reference);
      if (target !== undefined && isAggregateScalar(target)) {
        dependencies.add(reference);
        return false;
      }
      refusal = `${name} reads ${reference} outside an aggregate`;
      return false;
    }
    return undefined;
  });
  if (refusal !== undefined) {
    return { refused: refusal };
  }
  if (leaves.length === 0 && dependencies.size === 0) {
    return { refused: `${name} is not an aggregate` };
  }
  return {
    plan: {
      measure: {
        definition: stringify({ aggregate: print(parsed) }),
        leaves: leaves.map((planned) => planned.leaf),
        exact: leaves.every((planned) => EXACT_STATES.has(planned.leaf.state)),
        names: [name],
      },
      columns: leaves.flatMap((planned) => planned.columns),
      read: storedReads((c) => [
        readScalar(
          build,
          name,
          transform(parsed, (node: ClickHouseNode) => leafReads.get(node)?.(c) ?? node),
          false,
        ),
      ]),
      requires: { series: false, epoch: false },
      dependencies: [...dependencies],
      approximated: leaves
        .filter((planned) => planned.approximated)
        .map((planned) => planned.leaf.function),
    },
  };
}

const EXACT_STATES: ReadonlySet<RollupState> = new Set(['sum', 'min', 'max', 'state']);

/** Whether a scalar of the table is read at aggregate level: a measure, or an expression calling an aggregate. */
function isAggregateScalar(scalar: ViewScalarNode): boolean {
  if (scalar instanceof ViewMeasureScalarNode) {
    return true;
  }
  const text =
    typeof scalar.expression === 'string'
      ? scalar.expression
      : clickhouseDialect.render(scalar.expression).sql;
  return clickhouseDialect.textFacts(q.uncached.syntax.expression(text))?.callsAggregate ?? false;
}

/**
 * The aggregate call `node` without its `If` combinator and condition, and
 * the condition, such as `count()` and `StatusCode = 'Error'` for
 * `countIf(StatusCode = 'Error')` and `quantile(0.9)(Duration)` for
 * `quantileIf(0.9)(Duration, IsError)`. `undefined` for a call without an
 * `If` combinator, one whose combinators have no rollup state, and one with a
 * `FILTER` clause, which ClickHouse rejects beside the `If` combinator.
 */
export function conditionalForm(
  node: ClickHouseExpression,
): { plain: ClickHouseExpression; condition: ClickHouseExpression } | undefined {
  if (
    !('call' in node) ||
    node.call.over !== undefined ||
    node.call.filter !== undefined ||
    !isAggregateFunction(node.call.name)
  ) {
    return undefined;
  }
  const { call: written } = node;
  const combinators = trailingCombinators(written.name);
  if ('refused' in combinators || !combinators.conditional) {
    return undefined;
  }
  const condition = written.args[written.args.length - 1];
  if (condition === undefined) {
    return undefined;
  }
  return {
    plain: {
      call: {
        ...written,
        name: `${combinators.base}${combinators.orNull ? 'OrNull' : ''}`,
        args: written.args.slice(0, -1),
      },
    },
    condition,
  };
}

/**
 * `read`, an expression over stored states, with `condition` applied to the
 * rows of each aggregate it calls: a call with an `If` combinator also
 * requires `condition`, and any other aggregate call gains the `If`
 * combinator with `condition` as its last argument.
 */
export function filteredRead(
  read: ClickHouseExpression,
  condition: ClickHouseExpression,
): ClickHouseExpression {
  return transform(read, (node: ClickHouseNode) => {
    if (!('call' in node) || node.call.over !== undefined) {
      return node;
    }
    const { call: reading } = node;
    if (!isAggregateFunction(reading.name)) {
      return node;
    }
    if (peelCombinator(reading.name, 'If') !== undefined) {
      const last = reading.args[reading.args.length - 1]!;
      return {
        call: { ...reading, args: [...reading.args.slice(0, -1), and([last, condition])] },
      };
    }
    return { call: { ...reading, name: `${reading.name}If`, args: [...reading.args, condition] } };
  });
}

/** Splits trailing `If` and `OrNull` combinators from an aggregate name. */
function trailingCombinators(
  written: string,
): { base: string; conditional: boolean; orNull: boolean } | { refused: string } {
  const suffixes: ('If' | 'OrNull')[] = [];
  let base = written;
  for (;;) {
    const combinator = (['If', 'OrNull'] as const).find(
      (candidate) => !suffixes.includes(candidate) && peelCombinator(base, candidate) !== undefined,
    );
    if (combinator === undefined) {
      break;
    }
    base = peelCombinator(base, combinator)!;
    suffixes.unshift(combinator);
  }
  const outsideIf = suffixes.join() === 'If,OrNull';
  if (outsideIf && (base === 'count' || base.startsWith('uniq') || base.startsWith('quantiles'))) {
    return {
      refused: `${written} returns NULL only for a group without rows; write ${base}OrNullIf`,
    };
  }
  return { base, conditional: suffixes.includes('If'), orNull: suffixes.includes('OrNull') };
}

function planLeaf(
  build: QueryBuilder,
  stored: string,
  node: Extract<ClickHouseNode, { call: unknown }>,
): LeafPlan | { refused: string } {
  const { call: written } = node;
  const combinators = trailingCombinators(written.name);
  if ('refused' in combinators) {
    return combinators;
  }
  const { base, conditional, orNull } = combinators;
  if (written.distinct === true) {
    return { refused: `${written.name}(DISTINCT …) has no rollup state` };
  }
  const args = [...written.args];
  const filters: ClickHouseExpression[] = [];
  if (conditional) {
    const condition = args.pop();
    if (condition === undefined) {
      return { refused: `${written.name} has no condition` };
    }
    filters.push(condition);
  }
  if (written.filter !== undefined) {
    filters.push(written.filter);
  }
  const where = filters.length === 0 ? undefined : and(filters);
  const parameters = written.parameters ?? [];
  const plain = (
    state: RollupState,
    columns: RollupColumn[],
    read: LeafPlan['read'],
  ): LeafPlan => ({
    leaf: leaf(written.name, state),
    columns,
    read,
    approximated: false,
  });

  /** Count of rows with non-NULL arguments, used by `OrNull` reads. */
  const aggregated = (build: QueryBuilder, count: string, empty: ClickHouseExpression) => ({
    column: column(
      build,
      count,
      storedSum(
        ONE,
        and([
          ...args.map((arg) => call('isNotNull', [arg])),
          ...(where === undefined ? [] : [where]),
        ]),
      ),
      { simple: 'sum' },
    ),
    read: (c: StoredColumn, read: ClickHouseExpression) =>
      sql`if(sum(${c(count)}) = 0, ${empty}, ${read})`,
  });

  if (isStateFunction(base) && args.length >= 1 && parameters.length === 0) {
    if (orNull && (base === 'maxMap' || base === 'minMap' || base === 'sumMap')) {
      return { refused: `${written.name} has no rollup state` };
    }
    const insert =
      where === undefined ? call(`${base}State`, args) : call(`${base}StateIf`, [...args, where]);
    const state = column(build, stored, insert, { state: { function: base } });
    const count = aggregated(build, `${stored}_count`, NULL);
    const merged = (c: StoredColumn) => call(`${base}Merge`, [c(stored)]);
    return {
      leaf: leaf(written.name, base === 'any' ? 'any' : 'state'),
      columns: orNull ? [state, count.column] : [state],
      read: orNull ? (c) => count.read(c, merged(c)) : merged,
      approximated: false,
    };
  }

  const summed = (c: StoredColumn) => call('sum', [c(stored)]);
  if (base === 'count') {
    const counted = args.length === 0 ? where : notNullAnd(args[0]!, where);
    return plain(
      'sum',
      [column(build, stored, storedSum(ONE, counted), { simple: 'sum' })],
      orNull ? (c) => call('nullIf', [summed(c), integer(0)]) : summed,
    );
  }
  if (base === 'sum' && args.length === 1) {
    const sumColumn = column(build, stored, storedSum(args[0]!, where), { simple: 'sum' });
    if (!orNull) {
      return plain('sum', [sumColumn], summed);
    }
    const count = aggregated(build, `${stored}_count`, NULL);
    return plain('sum', [sumColumn, count.column], (c) => count.read(c, summed(c)));
  }
  if ((base === 'min' || base === 'max') && args.length === 1) {
    const extreme = flaggedExtreme(base, args[0]!, where, orNull, args[0]!);
    return plain(base, [column(build, stored, extreme.insert, { simple: base })], (c) =>
      extreme.read(c(stored)),
    );
  }
  if (base === 'avg' && args.length === 1) {
    const sum = `${stored}_sum`;
    const count = `${stored}_count`;
    const counted = notNullAnd(args[0]!, where);
    const read = (c: StoredColumn) => sql`sum(${c(sum)}) / sum(${c(count)})`;
    return plain(
      'sum',
      [
        column(build, sum, storedSum(args[0]!, where), { simple: 'sum' }),
        column(build, count, storedSum(ONE, counted), { simple: 'sum' }),
      ],
      orNull ? (c) => sql`if(sum(${c(count)}) = 0, NULL, ${read(c)})` : read,
    );
  }
  if ((UNIQ_FUNCTIONS.has(base) || EXACT_UNIQ_FUNCTIONS.has(base)) && args.length >= 1) {
    const insert =
      where === undefined
        ? call('uniqCombinedState', args)
        : call('uniqCombinedStateIf', [...args, where]);
    // A state over a Nullable argument merges to NULL when it holds no value, where `uniq`
    // returns 0. A uniq of at least one value is at least 1, so 0 means nothing was aggregated.
    const merged = (c: StoredColumn) => call('uniqCombinedMerge', [c(stored)]);
    return {
      leaf: leaf(written.name, 'uniqCombined'),
      columns: [column(build, stored, insert, { uniqCombined: {} })],
      read: (c) => call(orNull ? 'nullIf' : 'ifNull', [merged(c), integer(0)]),
      approximated: EXACT_UNIQ_FUNCTIONS.has(base),
    };
  }
  const plural = base.startsWith('quantiles');
  const single = plural ? base.replace(/^quantiles/, 'quantile') : base;
  if (
    (QUANTILE_FUNCTIONS.has(single) || EXACT_QUANTILE_FUNCTIONS.has(single)) &&
    args.length === 1
  ) {
    const parameterText = parameters.map((parameter) => print(parameter));
    const dd = single === 'quantileDD' || single === 'medianDD';
    const writtenLevels = dd ? parameterText.slice(1) : parameterText;
    const accuracy =
      dd && parameterText[0] !== undefined ? Number(parameterText[0]) : QUANTILE_ACCURACY;
    const levels = single.startsWith('median')
      ? ['0.5']
      : writtenLevels.length === 0 && !plural
        ? ['0.5']
        : writtenLevels;
    if (
      levels.length === 0 ||
      (!plural && levels.length > 1) ||
      !Number.isFinite(accuracy) ||
      levels.some((level) => !Number.isFinite(Number(level)))
    ) {
      return {
        refused: `${written.name} with parameters (${parameterText.join(', ')}) has no rollup state`,
      };
    }
    const insert =
      where === undefined
        ? call('quantileDDState', [args[0]!], [number(accuracy)])
        : call('quantileDDStateIf', [args[0]!, where], [number(accuracy)]);
    const merged = (c: StoredColumn) =>
      call(
        `${plural ? 'quantilesDD' : 'quantileDD'}Merge`,
        [c(stored)],
        [number(accuracy), ...levels.map(number)],
      );
    const columns = [column(build, stored, insert, { quantileDD: { accuracy } })];
    const count = aggregated(build, `${stored}_count`, plural ? { array: { items: [] } } : NULL);
    return {
      leaf: leaf(written.name, 'quantileDD'),
      columns: orNull ? [...columns, count.column] : columns,
      read: orNull ? (c) => count.read(c, merged(c)) : merged,
      approximated: EXACT_QUANTILE_FUNCTIONS.has(single),
    };
  }
  return { refused: `${written.name} has no rollup state` };
}
