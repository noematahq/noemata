import { describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { testMeasure } from '@noemata/frames/shared/testing/test_measure.ts';
import type { NamedRollupVariant } from '@noemata/db/resources/db_resource.ts';
import type { ScalarFixture, TableFixture } from '@noemata/frames/shared/testing/view_fixtures.ts';
import { scalarNodesOf } from '@noemata/frames/shared/testing/view_fixtures.ts';
import type { MeasureTable } from '@noemata/frames/shared/view/measure/validate_measures.ts';
import type { ParameterizedViewRelationNode } from '@noemata/frames/shared/view/model/parameterized_view_node.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { QueryExpressionNode } from '@noemata/sql/query_node.ts';
import { q } from '@noemata/sql/query_node.ts';
import { parameterizedRelationOf } from '../../testing/clickhouse_view_fixtures.ts';
import {
  renderRollupBackfill,
  renderRollupMaterializedView,
  renderRollupStableView,
  renderRollupTarget,
} from './rollup_ddl.ts';
import type { ClickHouseRollupShape, RollupShapeResult } from './rollup_shape.ts';
import { planRollupMeasure } from './rollup_measure_plan.ts';
import { clickhouseRollupShape } from './rollup_shape.ts';

/** The ClickHouse SQL of `node`. */
function text(node: QueryExpressionNode): string {
  return clickhouseDialect.render(node).sql;
}

/** The SQL of a shape's row filter, as its materialized view evaluates it. */
function whereText(shape: ClickHouseRollupShape): string | undefined {
  return shape.rowWhere === undefined ? undefined : text(shape.rowWhere);
}

const SCALARS: [string, ScalarFixture][] = [
  ['Requests', { title: 'Requests', expression: 'count()' }],
  ['Errors', { title: 'Errors', expression: "countIf(StatusCode = 'Error')" }],
  ['ErrorRate', { title: 'Error rate', expression: 'Errors / Requests' }],
  ['MeanDuration', { title: 'Mean duration', expression: 'avg(Duration)' }],
  ['SlowestDuration', { title: 'Slowest', expression: "maxIf(Duration, StatusCode = 'Error')" }],
  ['Callers', { title: 'Callers', expression: 'uniq(Caller)' }],
  ['Latency', { title: 'Latency', expression: 'quantile(0.95)(Duration)' }],
  ['MedianLatency', { title: 'Median latency', expression: 'quantile(0.5)(Duration)' }],
  ['Calls', { title: 'Calls', expression: 'count()' }],
  ['ExactLatency', { title: 'Exact latency', expression: 'quantileExact(0.95)(Duration)' }],
  ['LastBody', { title: 'Last body', expression: 'anyLast(Body)' }],
  ['Device', { title: 'Device', expression: "Attributes['device']" }],
  [
    'Bytes',
    {
      title: 'Bytes',
      measure: testMeasure({
        counter: {
          value: 'Value',
          where: "MetricName = 'bytes'",
          temporality: 'cumulative',
          nullable: false,
          monotonic: true,
        },
      }),
    },
  ],
  [
    'Ticks',
    {
      title: 'Ticks',
      measure: testMeasure({
        counter: {
          value: 'Value',
          where: "MetricName = 'ticks'",
          temporality: 'delta',
          nullable: false,
        },
      }),
    },
  ],
  ['BytesRate', { title: 'Bytes rate', measure: testMeasure({ rate: { of: 'Bytes' } }) }],
  ['TicksRate', { title: 'Ticks rate', measure: testMeasure({ rate: { of: 'Ticks' } }) }],
  [
    'Heap',
    {
      title: 'Heap',
      measure: testMeasure({
        level: { value: 'Value', where: "MetricName = 'heap'", combine: 'sum' },
      }),
    },
  ],
  [
    'PeakHeap',
    {
      title: 'Peak heap',
      measure: testMeasure({
        level: { value: 'Value', where: "MetricName = 'heap'", reduce: 'max', combine: 'max' },
      }),
    },
  ],
  [
    'Histogram',
    {
      title: 'Histogram',
      measure: testMeasure({
        distribution: {
          buckets: 'BucketCounts',
          bounds: 'ExplicitBounds',
          sum: 'Sum',
          temporality: 'delta',
          where: "MetricName = 'duration'",
        },
      }),
    },
  ],
  ['P95', { title: 'p95', measure: testMeasure({ quantile: { of: 'Histogram', at: 0.95 } }) }],
];

/** The fixture as the table a measure plan reads, with its scalars as nodes. */
function measureTable(table: Omit<TableFixture, 'table'>): MeasureTable {
  return { ...table, scalars: scalarNodesOf(table.scalars) };
}

const TABLE: TableFixture = {
  table: 'otel_metrics',
  timestamp: q.cached.syntax.expression('TimeUnix'),
  where: clickhouseDialect.parseExpressionOrThrow(q.uncached, "ServiceName != ''"),
  timeseries: {
    identity: [
      q.cached.syntax.expression('ServiceName'),
      q.cached.syntax.expression('MetricName'),
      q.cached.syntax.expression('Attributes'),
    ],
    accumulationStart: q.cached.syntax.expression('StartTimeUnix'),
  },
  scalars: new Map(SCALARS),
};
const DATA = parameterizedRelationOf('data', TABLE);

function shapeOf(
  rollup: Partial<NamedRollupVariant>,
  table: ParameterizedViewRelationNode = DATA,
): RollupShapeResult {
  return clickhouseRollupShape({
    namespace: 'noemata',
    name: 'by_service',
    rollup: { grain: '1m', dimensions: ['ServiceName'], measures: [], ...rollup },
    table,
  });
}

function shape(rollup: Partial<NamedRollupVariant>): ClickHouseRollupShape {
  const result = shapeOf(rollup);
  if ('refused' in result) {
    throw new Error(result.refused.join('\n'));
  }
  return result.shape;
}

/** The stored columns and read scalars of a shape, as plain rows. */
function serializeShape(stored: ClickHouseRollupShape) {
  return {
    dimensions: stored.dimensions.map(
      (dimension) => `${dimension.name} = ${text(dimension.insert)}`,
    ),
    columns: stored.columns.map((column) => `${column.name} = ${text(column.insert)}`),
    reads: Object.fromEntries(
      [...stored.reads].map(([name, reads]) => [
        name,
        reads.map((read) => `${read.name} = ${text(read.expression)}`),
      ]),
    ),
    rowScalars: stored.rowScalars.map((scalar) => `${scalar.name} = ${text(scalar.expression)}`),
  };
}

describe('clickhouseRollupShape', () => {
  it('stores plain aggregates as values and decomposes a ratio into its leaves', () => {
    expect(
      serializeShape(shape({ measures: ['ErrorRate', 'MeanDuration', 'SlowestDuration'] })),
    ).toEqual({
      dimensions: ['ServiceName = ServiceName'],
      columns: [
        "Errors__0 = sumSimpleStateIf(toUInt64(1), StatusCode = 'Error')",
        'MeanDuration__0_count = sumSimpleStateIf(toUInt64(1), Duration IS NOT NULL)',
        'MeanDuration__0_sum = sumSimpleState(Duration)',
        'Requests__0 = sumSimpleState(toUInt64(1))',
        "SlowestDuration__0 = maxSimpleState(CASE WHEN StatusCode = 'Error' THEN (1, Duration) ELSE (0, Duration) END)",
      ],
      reads: {
        ErrorRate: ['ErrorRate = Errors / Requests'],
        MeanDuration: ['MeanDuration = sum(MeanDuration__0_sum) / sum(MeanDuration__0_count)'],
        SlowestDuration: [
          'SlowestDuration = maxIf(tupleElement(SlowestDuration__0, 2), tupleElement(SlowestDuration__0, 1) = 1)',
        ],
        Errors: ['Errors = sum(Errors__0)'],
        Requests: ['Requests = sum(Requests__0)'],
      },
      rowScalars: [],
    });
  });

  it('stores sketches for distinct counts and approximate quantiles', () => {
    expect(serializeShape(shape({ measures: ['Callers', 'Latency'] }))).toMatchObject({
      columns: [
        'Callers__0 = uniqCombinedState(Caller)',
        'Latency__0 = quantileDDState(0.01)(Duration)',
      ],
      reads: {
        Callers: ['Callers = coalesce(uniqCombinedMerge(Callers__0), 0)'],
        Latency: ['Latency = quantileDDMerge(0.01, 0.95)(Latency__0)'],
      },
    });
  });

  it('stores one column per distinct state and reads every measure that shares it from that column', () => {
    expect(
      serializeShape(shape({ measures: ['Latency', 'MedianLatency', 'Requests', 'Calls'] })),
    ).toMatchObject({
      columns: [
        'Calls__0 = sumSimpleState(toUInt64(1))',
        'Latency__0 = quantileDDState(0.01)(Duration)',
      ],
      reads: {
        Latency: ['Latency = quantileDDMerge(0.01, 0.95)(Latency__0)'],
        MedianLatency: ['MedianLatency = quantileDDMerge(0.01, 0.5)(Latency__0)'],
        Requests: ['Requests = sum(Calls__0)'],
        Calls: ['Calls = sum(Calls__0)'],
      },
    });
  });

  it('refuses exact functions over sketches and aggregates without a state', () => {
    expect(shapeOf({ measures: ['ExactLatency', 'LastBody'] })).toEqual({
      refused: [
        'measure LastBody: anyLast has no rollup state',
        'measure ExactLatency: quantileExact over a quantileDD state',
      ],
    });
  });

  it('refuses per-series measures whose identity is not among the dimensions', () => {
    expect(shapeOf({ measures: ['Bytes', 'Heap', 'Ticks', 'PeakHeap'] })).toEqual({
      refused: [
        'measure Bytes folds per series and needs the identity (ServiceName, MetricName, Attributes) among the dimensions',
        'measure Bytes differences a cumulative value and needs the accumulation start StartTimeUnix among the dimensions',
        'measure Heap folds per series and needs the identity (ServiceName, MetricName, Attributes) among the dimensions',
      ],
    });
  });

  it('stores a cumulative rate through its counter and adds sample bounds for a delta rate', () => {
    const dimensions = ['ServiceName', 'MetricName', 'Attributes', 'StartTimeUnix'];
    const counter = shape({ dimensions, measures: ['Bytes'] });
    const cumulative = shape({ dimensions, measures: ['BytesRate'] });
    const delta = shape({ dimensions, measures: ['TicksRate'] });
    const both = shape({ dimensions, measures: ['Ticks', 'TicksRate'] });
    expect({
      cumulativeColumns: cumulative.columns,
      cumulativeMeasures: [...cumulative.measures.keys()],
      deltaColumns: delta.columns.map(({ name }) => name),
      deltaMeasures: [...delta.measures.keys()],
      sums: both.columns
        .filter(({ name }) => name.endsWith('sum'))
        .map(({ name, merge }) => ({ name, merge })),
    }).toEqual({
      cumulativeColumns: counter.columns,
      cumulativeMeasures: ['BytesRate', 'Bytes'],
      deltaColumns: ['Ticks__first', 'Ticks__last', 'Ticks__rate_sum'],
      deltaMeasures: ['TicksRate'],
      sums: [
        { name: 'Ticks__rate_sum', merge: { simple: 'sumMap' } },
        { name: 'Ticks__sum', merge: { simple: 'sum' } },
      ],
    });
  });

  it('allows guaranteed epoch-free rates and requires series dimensions for delta rates', () => {
    const withoutEpoch = {
      ...TABLE,
      timeseries: { identity: TABLE.timeseries!.identity },
    };
    expect({
      cumulative: planRollupMeasure(testInterning.cached, 'BytesRate', measureTable(withoutEpoch)),
      delta: shapeOf({ measures: ['TicksRate'] }),
    }).toEqual({
      cumulative: { plan: expect.objectContaining({ requires: { series: true, epoch: false } }) },
      delta: {
        refused: [
          'measure TicksRate folds per series and needs the identity (ServiceName, MetricName, Attributes) among the dimensions',
        ],
      },
    });
  });

  it.each([{}, { monotonic: true }, { nullable: false }])(
    'refuses epoch-free counters with incomplete guarantees: %j',
    (guarantees) => {
      const table: TableFixture = {
        ...TABLE,
        timeseries: { identity: TABLE.timeseries!.identity },
        scalars: new Map([
          [
            'Bytes',
            {
              title: 'Bytes',
              measure: testMeasure({
                counter: {
                  value: 'Value',
                  temporality: 'cumulative',
                  ...guarantees,
                },
              }),
            },
          ],
        ]),
      };
      expect(planRollupMeasure(testInterning.cached, 'Bytes', measureTable(table))).toEqual({
        refused: expect.stringContaining('epoch-free rollups require'),
      });
    },
  );

  it.each([
    { nullable: undefined, monotonic: true, reason: 'nullable: false' },
    { nullable: true, monotonic: true, reason: 'nullable: false' },
    { nullable: false, monotonic: undefined, reason: 'monotonic: true' },
    { nullable: false, monotonic: false, reason: 'monotonic: true' },
  ])('refuses a cumulative rate without $reason', ({ nullable, monotonic, reason }) => {
    const table: TableFixture = {
      ...TABLE,
      scalars: new Map(TABLE.scalars).set('Bytes', {
        title: 'Bytes',
        measure: testMeasure({
          counter: {
            value: 'Value',
            temporality: 'cumulative',
            ...(nullable === undefined ? {} : { nullable }),
            ...(monotonic === undefined ? {} : { monotonic }),
          },
        }),
      }),
    };
    expect(planRollupMeasure(testInterning.cached, 'BytesRate', measureTable(table))).toEqual({
      refused:
        `BytesRate requires Bytes to declare ${reason}` +
        (reason === 'monotonic: true' ? ' within each accumulation epoch' : '') +
        ' for a rollup rate',
    });
  });

  it('stores per-series samples when the dimensions hold the identity and epoch', () => {
    const stored = shape({
      dimensions: ['ServiceName', 'MetricName', 'Attributes', 'StartTimeUnix'],
      measures: ['Bytes', 'Heap'],
    });
    expect(serializeShape(stored)).toMatchObject({
      columns: [
        "Bytes__first = minSimpleState(CASE WHEN MetricName = 'bytes' THEN (0, toUnixTimestamp64Nano(toDateTime64(TimeUnix, 9, 'UTC')), toFloat64(Value)) ELSE (1, toUnixTimestamp64Nano(toDateTime64(TimeUnix, 9, 'UTC')), toFloat64(Value)) END)",
        "Bytes__last = maxSimpleState(CASE WHEN MetricName = 'bytes' THEN (1, toUnixTimestamp64Nano(toDateTime64(TimeUnix, 9, 'UTC')), toFloat64(Value)) ELSE (0, toUnixTimestamp64Nano(toDateTime64(TimeUnix, 9, 'UTC')), toFloat64(Value)) END)",
        "Bytes__max = maxSimpleState(CASE WHEN MetricName = 'bytes' THEN (1, toFloat64(Value)) ELSE (0, 0.) END)",
        "Bytes__min = minSimpleState(CASE WHEN MetricName = 'bytes' THEN (0, toFloat64(Value)) ELSE (1, 0.) END)",
        "Heap__last = maxSimpleState(CASE WHEN MetricName = 'heap' THEN (1, toUnixTimestamp64Nano(toDateTime64(TimeUnix, 9, 'UTC')), Value) ELSE (0, toUnixTimestamp64Nano(toDateTime64(TimeUnix, 9, 'UTC')), Value) END)",
      ],
    });
  });

  it('stores a delta distribution and reads its quantile through the shared lowering', () => {
    const stored = shape({ measures: ['P95'] });
    expect(serializeShape(stored).columns).toEqual([
      "Histogram__buckets = sumMapSimpleStateIf(mapFromArrays(range(length(BucketCounts)), arrayMap(__c -> toFloat64(__c), BucketCounts)), MetricName = 'duration')",
      "Histogram__ladders = groupUniqArrayArraySimpleStateIf([ExplicitBounds], MetricName = 'duration')",
      "Histogram__sum = sumSimpleStateIf(Sum, MetricName = 'duration')",
    ]);
    expect([...stored.measures.keys()].sort()).toEqual(['Histogram', 'P95']);
  });

  it('refuses non-deterministic calls in each rollup part', () => {
    const table = parameterizedRelationOf('data', {
      ...TABLE,
      scalars: new Map([
        ...SCALARS,
        [
          'Jittered',
          {
            title: 'Jittered',
            expression: 'sum(arraySum(arrayMap(x -> x * rand(), [Value])))',
          },
        ],
        ['Sampled', { title: 'Sampled', expression: 'rand() % 2 = 0' }],
        ['SampledCount', { title: 'Sampled count', expression: 'countIf(Sampled)' }],
        ['Stamped', { title: 'Stamped', expression: 'rand() % 10' }],
      ]),
    });
    expect(
      shapeOf(
        { dimensions: ['ServiceName', 'Stamped'], measures: ['Jittered', 'SampledCount'] },
        table,
      ),
    ).toEqual({
      refused: [
        'scalar Sampled calls rand(), which can return a different value for the same row',
        'scalar Stamped calls rand(), which can return a different value for the same row',
        'column Jittered__0 calls rand(), which can return a different value for the same row',
      ],
    });
    const deterministic = shapeOf(
      { measures: ['Spread'] },
      parameterizedRelationOf('data', {
        ...TABLE,
        scalars: new Map([
          ...SCALARS,
          [
            'Spread',
            { title: 'Spread', expression: 'sum(arraySum(arrayMap(x -> x * 2, [Value])))' },
          ],
        ]),
      }),
    );
    expect('refused' in deterministic ? deterministic.refused : []).toEqual([]);
  });

  it('rejects query-bound names in materialized-view expressions', () => {
    const table = parameterizedRelationOf('data', {
      ...TABLE,
      scalars: new Map<string, ScalarFixture>([
        ...SCALARS,
        [
          'Slot',
          { title: 'Slot', expression: 'intDiv(toUnixTimestamp(TimeUnix), _time_interval)' },
        ],
        [
          'Recent',
          {
            title: 'Recent',
            expression: 'countIf(TimeUnix >= fromUnixTimestamp64Milli(_time_start))',
          },
        ],
        ['RequestRate', { title: 'Request rate', expression: 'count() / (_time_grain / 1000)' }],
      ]),
    });
    const refused = (rollup: Partial<NamedRollupVariant>) => {
      const result = shapeOf(rollup, table);
      return 'refused' in result ? result.refused : 'accepted';
    };
    expect({
      dimension: refused({ dimensions: ['ServiceName', 'Slot'], measures: ['Requests'] }),
      aggregate: refused({ measures: ['Recent'] }),
      where: refused({
        measures: ['Requests'],
        where: 'TimeUnix < fromUnixTimestamp64Milli(_time_end)',
      }),
      // The aggregate is stored; the query's row extent divides it when the rollup is read.
      outsideAggregate: refused({ measures: ['RequestRate'] }),
    }).toMatchInlineSnapshot(`
      {
        "aggregate": [
          "column Recent__0 references query-bound name _time_start; materialized views cannot evaluate it",
        ],
        "dimension": [
          "scalar Slot references query-bound name _time_interval; materialized views cannot evaluate it",
        ],
        "outsideAggregate": "accepted",
        "where": [
          "the rollup's where references query-bound name _time_end; materialized views cannot evaluate it",
        ],
      }
    `);
  });

  it('reports only the session-dependence reason when both checks apply', () => {
    const table = parameterizedRelationOf('data', {
      ...TABLE,
      scalars: new Map([
        ...SCALARS,
        ['Zoned', { title: 'Zoned', expression: "countIf(timezone() = 'UTC')" }],
      ]),
    });
    expect(shapeOf({ measures: ['Zoned'] }, table)).toEqual({
      refused: [
        'column Zoned__0 calls timezone(), which a materialized view evaluates in the inserting session',
      ],
    });
  });

  it('projects the row scalars the stored columns read', () => {
    const table = parameterizedRelationOf('data', {
      ...TABLE,
      scalars: new Map([
        ...SCALARS,
        ['DeviceErrors', { title: 'Device errors', expression: "countIf(Device = 'a')" }],
        ['pod', { title: 'pod', expression: "ResourceAttributes['k8s.pod.name']" }],
      ]),
    });
    const result = shapeOf({ measures: ['DeviceErrors'], dimensions: ['pod'] }, table);
    if ('refused' in result) {
      throw new Error(result.refused.join('\n'));
    }
    expect(serializeShape(result.shape)).toMatchObject({
      dimensions: ['pod = pod'],
      rowScalars: ["Device = Attributes['device']", "pod = ResourceAttributes['k8s.pod.name']"],
    });
  });

  it('keeps the hash across measure order and retention, and changes it with the grain', () => {
    const a = shape({ measures: ['Requests', 'Errors'] });
    const b = shape({ measures: ['Errors', 'Requests'], retention: '30d' });
    const c = shape({ measures: ['Requests', 'Errors'], grain: '5m' });
    expect(a.hash).toBe(b.hash);
    expect(a.hash).not.toBe(c.hash);
    expect(a.target).toBe(`noemata_rollup_by_service__${a.hash.slice(0, 8)}`);
    expect(a.stable).toBe('noemata_rollup_by_service');
  });

  it('refuses grains off the ladder and a cascade that does not coarsen its source', () => {
    expect(shapeOf({ grain: '3m', measures: ['Requests'] })).toEqual({
      refused: ['grain "3m" does not divide the 5 minutes bucket'],
    });
    const source = shape({ measures: ['Requests'], grain: '5m' });
    const cascade = (grain: string) =>
      clickhouseRollupShape({
        namespace: 'noemata',
        name: 'by_service_1h',
        rollup: { grain, dimensions: ['ServiceName'], measures: ['Requests'], finer: 'by_service' },
        table: DATA,
        source,
      });
    expect(cascade('2m')).toEqual({
      refused: ["grain of 120000 ms is not a coarser multiple of the source rollup's 300000 ms"],
    });
    const coarse = cascade('1h');
    expect('shape' in coarse && coarse.shape.columns.map((column) => text(column.insert))).toEqual([
      'sumSimpleState(Requests__0)',
    ]);
  });
});

describe('SQL placeholders', () => {
  // Both the route filter and its param comparison bind HostName.
  const HOSTED = parameterizedRelationOf('data', {
    ...TABLE,
    where: q.uncached.binary(
      q.uncached.syntax.expression('has(mapValues(ResourceAttributes), {HostName:String})'),
      { and: {} },
      q.uncached.binary(
        q.uncached.ident('host'),
        { equal: {} },
        q.uncached.param('HostName', 'web-1', 'string'),
      ),
    ),
    scalars: new Map([
      ...SCALARS,
      [
        'OnHost',
        { title: 'On host', expression: "ResourceAttributes['host.name'] = {HostName:String}" },
      ],
    ]),
  });

  function hostedShape(params: Record<string, string>): RollupShapeResult {
    return clickhouseRollupShape({
      namespace: 'noemata',
      name: 'by_host',
      rollup: { grain: '1m', dimensions: ['ServiceName', 'OnHost'], measures: [] },
      table: HOSTED.bound({ params, frameId: 'hosts', hostFrameId: 'hosts' }),
    });
  }

  it('inlines view values into every part and hashes each value separately', () => {
    const [web, db] = [hostedShape({ HostName: 'web-1' }), hostedShape({ HostName: 'db-1' })];
    if ('refused' in web || 'refused' in db) {
      throw new Error('expected both shapes');
    }
    expect({
      where: whereText(web.shape),
      rowScalars: web.shape.rowScalars.map(({ name, expression }) => ({
        name,
        sql: text(expression),
      })),
      sameHash: web.shape.hash === db.shape.hash,
    }).toEqual({
      where: "has(mapValues(ResourceAttributes), 'web-1') AND host = 'web-1'",
      rowScalars: [{ name: 'OnHost', sql: "ResourceAttributes['host.name'] = 'web-1'" }],
      sameHash: false,
    });
  });

  it('refuses parts with unbound placeholders', () => {
    // The comparison's bound parameter carries its own value; the filter's placeholder does not.
    expect(hostedShape({})).toEqual({
      refused: [
        "the table's where reads {HostName:String}, which the view binds no value for",
        'scalar OnHost reads {HostName:String}, which the view binds no value for',
      ],
    });
    expect(
      clickhouseRollupShape({
        namespace: 'noemata',
        name: 'by_host',
        rollup: { grain: '1m', dimensions: ['ServiceName'], measures: [] },
        table: parameterizedRelationOf('data', {
          ...TABLE,
          where: q.uncached.syntax.expression(
            'has(mapValues(ResourceAttributes), {HostName:String})',
          ),
        }),
      }),
    ).toEqual({
      refused: ["the table's where reads {HostName:String}, which the view binds no value for"],
    });
  });
});

describe('a cascade over a filtered view table', () => {
  it('reads its source rollup without the predicate the source applied', () => {
    const filtered = parameterizedRelationOf('data', {
      ...TABLE,
      where: clickhouseDialect.parseExpressionOrThrow(q.uncached, 'Value > 0'),
    });
    const source = shapeOf({ measures: ['Requests'], grain: '5m' }, filtered);
    if ('refused' in source) {
      throw new Error(source.refused.join('\n'));
    }
    const coarse = clickhouseRollupShape({
      namespace: 'noemata',
      name: 'by_service_1h',
      rollup: {
        grain: '1h',
        dimensions: ['ServiceName'],
        measures: ['Requests'],
        finer: 'by_service',
      },
      table: filtered,
      source: source.shape,
    });
    if ('refused' in coarse) {
      throw new Error(coarse.refused.join('\n'));
    }
    const statements = [
      renderRollupTarget(coarse.shape).sql,
      renderRollupMaterializedView(coarse.shape).sql(0),
      renderRollupBackfill(coarse.shape).sql({ fromMs: 0, toMs: 3_600_000 }),
    ];
    expect({
      source: whereText(source.shape),
      cascade: whereText(coarse.shape),
      readsValue: statements.some((sql) => sql.includes('Value')),
    }).toEqual({ source: 'Value > 0', cascade: undefined, readsValue: false });
  });
});

describe('the filters of measures', () => {
  /** Stored dimension expressions and the rollup's row filter. */
  const stored = (result: ClickHouseRollupShape) => ({
    dimensions: result.dimensions.map((dimension) => text(dimension.insert)),
    where: whereText(result),
  });

  it('keeps the rows its measures read and stores the conditions no dimension computes', () => {
    expect({
      one: stored(shape({ measures: ['Ticks'] })),
      unfiltered: stored(shape({ measures: ['Ticks', 'Requests'] })),
      computed: stored(
        shape({ dimensions: ['ServiceName', 'MetricName'], measures: ['Ticks', 'Requests'] }),
      ),
    }).toMatchInlineSnapshot(`
      {
        "computed": {
          "dimensions": [
            "ServiceName",
            "MetricName",
          ],
          "where": "ServiceName != ''",
        },
        "one": {
          "dimensions": [
            "ServiceName",
          ],
          "where": "ServiceName != '' AND MetricName = 'ticks'",
        },
        "unfiltered": {
          "dimensions": [
            "MetricName = 'ticks'",
            "ServiceName",
          ],
          "where": "ServiceName != ''",
        },
      }
    `);
  });

  it('carries the filter dimensions of its source into a cascade', () => {
    const rollup = { measures: ['Ticks', 'Requests'] };
    const source = shape(rollup);
    const coarse = clickhouseRollupShape({
      namespace: 'noemata',
      name: 'by_service_1h',
      rollup: { grain: '1h', dimensions: ['ServiceName'], ...rollup, finer: 'by_service' },
      table: DATA,
      source,
    });
    if ('refused' in coarse) {
      throw new Error(coarse.refused.join('\n'));
    }
    expect(coarse.shape.dimensions.map((dimension) => text(dimension.insert))).toEqual(
      source.dimensions.map((dimension) => dimension.name),
    );
    expect(source.dimensions.map((dimension) => text(dimension.insert))).toEqual([
      "MetricName = 'ticks'",
      'ServiceName',
    ]);
  });
});

describe('recorded definitions', () => {
  /** The shape's recorded definition rendered back to SQL. */
  const recorded = (shape: ClickHouseRollupShape) => {
    const definition = shape.definition;
    if (definition === null) {
      return null;
    }
    const sql = (node: QueryExpressionNode) => clickhouseDialect.render(node).sql;
    return {
      timestamp: sql(definition.timestamp),
      dimensions: definition.dimensions.map(
        ({ name, definition: stored }) => `${name} = ${sql(stored)}`,
      ),
      where: definition.where.map(sql),
      states: definition.states.map(
        ({ name, definition: state, merge }) => `${name} = ${sql(state)} by ${merge}`,
      ),
    };
  };
  const spans = parameterizedRelationOf('spans', {
    table: 'otel_traces',
    timestamp: q.cached.syntax.expression('Timestamp'),
    where: clickhouseDialect.parseExpressionOrThrow(
      q.uncached,
      "ServiceName != '' AND NOT IsProbe",
    ),
    scalars: new Map<string, ScalarFixture>([
      ['ServiceName', { title: 'Service', expression: 'lower(ServiceName)' }],
      ['IsError', { title: 'Is error', expression: "StatusCode = 'Error'" }],
      ['IsProbe', { title: 'Is probe', expression: "SpanName = 'probe'" }],
      ['Errors', { title: 'Errors', expression: 'countIf(IsError)' }],
    ]),
  });
  const declare = (rollup: NamedRollupVariant, source?: ClickHouseRollupShape) => {
    const result = clickhouseRollupShape({
      namespace: 'noemata',
      name: rollup.finer === undefined ? 'by_error' : 'by_error_1h',
      rollup,
      table: spans,
      ...(source === undefined ? {} : { source }),
    });
    if ('refused' in result) {
      throw new Error(result.refused.join('\n'));
    }
    return result.shape;
  };

  it('records each part over the physical columns, and a cascade records its source rows', () => {
    const base = declare({
      grain: '1m',
      dimensions: ['ServiceName', 'IsError'],
      measures: ['Errors'],
    });
    const cascade = declare(
      { grain: '1h', dimensions: ['ServiceName'], measures: ['Errors'], finer: 'by_error' },
      base,
    );
    const physical = {
      timestamp: 'Timestamp',
      where: ["lower(ServiceName) != ''", "NOT SpanName = 'probe'"],
      states: [
        `Errors__0 = sumSimpleStateIf(toUInt64(1), StatusCode = 'Error') by {"simple":"sum"}`,
      ],
    };
    expect({ base: recorded(base), cascade: recorded(cascade) }).toEqual({
      base: {
        ...physical,
        dimensions: ['ServiceName = lower(ServiceName)', "IsError = StatusCode = 'Error'"],
      },
      cascade: { ...physical, dimensions: ['ServiceName = lower(ServiceName)'] },
    });
  });

  it('includes the rollup filter in its stored rows and hash', () => {
    const rollup: NamedRollupVariant = {
      grain: '1m',
      dimensions: ['ServiceName'],
      measures: ['Errors'],
    };
    const errors = declare({ ...rollup, where: 'IsError' });
    const all = declare(rollup);
    expect({
      whereSQL: whereText(errors),
      where: recorded(errors)?.where,
      sameHash: errors.hash === all.hash,
    }).toEqual({
      whereSQL: "ServiceName != '' AND NOT IsProbe AND IsError",
      where: ["lower(ServiceName) != ''", "NOT SpanName = 'probe'", "StatusCode = 'Error'"],
      sameHash: false,
    });
  });

  it('reads a cascade from a finer variant with the same filter', () => {
    const base = declare({
      grain: '1m',
      dimensions: ['ServiceName'],
      measures: ['Errors'],
      where: 'IsError',
    });
    const cascade = declare(
      {
        grain: '1h',
        dimensions: ['ServiceName'],
        measures: ['Errors'],
        finer: 'by_error',
        where: 'IsError',
      },
      base,
    );
    expect({
      source: cascade.source,
      whereSQL: whereText(cascade),
      where: cascade.definition.where,
    }).toEqual({
      source: { rollup: { target: base.target, grainMs: base.grainMs } },
      whereSQL: undefined,
      where: base.definition.where,
    });
  });
});

describe('planRollupMeasure', () => {
  it('reads exact functions from matching sketches and refuses missing states', () => {
    const planned = (name: string) => {
      const result = planRollupMeasure(testInterning.cached, name, measureTable(TABLE));
      return 'refused' in result
        ? result
        : { measure: result.plan.measure, approximated: result.plan.approximated };
    };
    expect({ exact: planned('ExactLatency'), last: planned('LastBody') }).toEqual({
      exact: {
        measure: {
          definition: '{"aggregate":"quantileExact(0.95)(Duration)"}',
          leaves: [{ function: 'quantileExact', state: 'quantileDD' }],
          exact: false,
          names: ['ExactLatency'],
        },
        approximated: ['quantileExact'],
      },
      last: { refused: 'LastBody: anyLast has no rollup state' },
    });
  });
});

describe('the OrNull combinator', () => {
  const ORNULL: [string, string][] = [
    ['Count', 'countOrNull()'],
    ['CountIf', "countOrNullIf(StatusCode = 'Error')"],
    ['Sum', 'sumOrNull(Duration)'],
    ['SumIf', "sumIfOrNull(Duration, StatusCode = 'Error')"],
    ['Mean', "avgOrNullIf(Duration, StatusCode = 'Error')"],
    ['Slowest', 'maxOrNull(Duration)'],
    ['SlowestIf', "maxOrNullIf(Duration, StatusCode = 'Error')"],
    ['Callers', 'uniqOrNull(Caller)'],
    ['Latency', 'quantileOrNull(0.9)(Duration)'],
    ['Latencies', 'quantilesOrNull(0.5, 0.9)(Duration)'],
    ['PlainLatencies', 'quantiles(0.5, 0.9)(Duration)'],
    ['CountIfOrNull', "countIfOrNull(StatusCode = 'Error')"],
    ['UniqIfOrNull', "uniqIfOrNull(Caller, StatusCode = 'Error')"],
    ['LatenciesIfOrNull', "quantilesIfOrNull(0.5)(Duration, StatusCode = 'Error')"],
  ];
  const table: TableFixture = {
    table: 'otel_traces',
    timestamp: q.cached.syntax.expression('Timestamp'),
    scalars: new Map(ORNULL.map(([name, expression]) => [name, { title: name, expression }])),
  };

  it('reads NULL, or [] for quantiles, when a leaf aggregated no value, and refuses the IfOrNull spellings that return NULL only for a group without rows', () => {
    expect(
      Object.fromEntries(
        ORNULL.map(([name]) => {
          const planned = planRollupMeasure(testInterning.cached, name, measureTable(table));
          return [
            name,
            'refused' in planned
              ? planned.refused
              : {
                  columns: planned.plan.columns.map(
                    (column) => `${column.name} = ${text(column.insert)}`,
                  ),
                  read: planned.plan.read(new Map()).map((read) => text(read.expression)),
                },
          ];
        }),
      ),
    ).toMatchSnapshot();
  });
});

describe('aggregates stored as their own state', () => {
  const STATES: [string, string][] = [
    ['Last', 'argMax(Value, TimeUnix)'],
    ['LastIf', "argMaxIf(Value, TimeUnix, MetricName = 'up')"],
    ['LastOrNull', 'argMaxOrNull(Value, TimeUnix)'],
    ['LastIfOrNull', "argMaxIfOrNull(Value, TimeUnix, MetricName = 'up')"],
    ['FirstKind', 'argMin(Kind, tuple(TimeUnix, EventId))'],
    [
      'Increase',
      'arraySum(mapValues(maxMap(map(SeriesKey, Value)))) - arraySum(mapValues(minMap(map(SeriesKey, Value))))',
    ],
    ['MaxMapOrNull', 'maxMapOrNull(map(SeriesKey, Value))'],
    ['Workspace', "anyIf(Workspace, Workspace != '')"],
  ];
  const table: TableFixture = {
    table: 'otel_metrics_sum',
    timestamp: q.cached.syntax.expression('TimeUnix'),
    scalars: new Map(STATES.map(([name, expression]) => [name, { title: name, expression }])),
  };

  it('stores state aggregates and marks any inexact', () => {
    expect(
      Object.fromEntries(
        STATES.map(([name]) => {
          const planned = planRollupMeasure(testInterning.cached, name, measureTable(table));
          return [
            name,
            'refused' in planned
              ? planned.refused
              : {
                  columns: planned.plan.columns.map(
                    (column) => `${column.name} = ${text(column.insert)}`,
                  ),
                  read: planned.plan.read(new Map()).map((read) => text(read.expression)),
                  exact: planned.plan.measure.exact,
                },
          ];
        }),
      ),
    ).toMatchSnapshot();
  });
});

describe('rollup DDL', () => {
  const stored = shape({ measures: ['Requests'], retention: '400d' });
  /** The settings a query pins, with `transform_null_in` and the asterisk settings, which the materialized view's query applies. */
  const viewSettings =
    "join_default_strictness = 'ALL', join_use_nulls = 0, aggregate_functions_null_for_empty = 0, " +
    'cast_keep_nullable = 0, enable_global_with_statement = 1, prefer_column_name_to_alias = 0, ' +
    'transform_null_in = 0, asterisk_include_materialized_columns = 1, asterisk_include_alias_columns = 1';
  const installerSettings = `session_timezone = 'UTC', ${viewSettings}, enable_analyzer = 1`;

  it('renders the target, the materialized view, a backfill chunk, and the stable view', () => {
    const suffix = stored.hash.slice(0, 8);
    const select =
      "SELECT ServiceName, toStartOfInterval(TimeUnix, INTERVAL 1 MINUTE, 'UTC') AS _bucket, " +
      'sumSimpleState(toUInt64(1)) AS Requests__0 FROM otel_metrics';
    const type = 'toTypeName(ServiceName)';
    const storedServiceName =
      `CAST(ServiceName, if(startsWith(${type}, 'LowCardinality(') AND ` +
      `NOT match(${type}, '^LowCardinality[(](Nullable[(])?(Fixed)?String'), ` +
      `substring(${type}, 16, length(${type}) - 16), ${type})) AS ServiceName`;
    expect({
      target: renderRollupTarget(stored).sql,
      view: renderRollupMaterializedView(stored).sql(1_000),
      backfill: renderRollupBackfill(stored).sql({ fromMs: 0, toMs: 1_000 }),
      stable: renderRollupStableView(stored).sql,
    }).toEqual({
      target:
        `CREATE TABLE noemata_rollup_by_service__${suffix} ENGINE = AggregatingMergeTree ` +
        'PARTITION BY toDate(_bucket) ORDER BY (ServiceName, _bucket) TTL toDateTime(_bucket) + INTERVAL 400 DAY ' +
        `SETTINGS allow_nullable_key = 1, non_replicated_deduplication_window = 1000 EMPTY AS SELECT ${storedServiceName}, _bucket, Requests__0 ` +
        `FROM (${select} WHERE ServiceName != '' GROUP BY ServiceName, _bucket) SETTINGS ${installerSettings}`,
      view:
        `CREATE MATERIALIZED VIEW noemata_rollup_by_service__${suffix}_mv ` +
        `TO noemata_rollup_by_service__${suffix} AS ${select} WHERE ServiceName != '' AND ` +
        "TimeUnix >= fromUnixTimestamp64Milli(toInt64(1000), 'UTC') GROUP BY ServiceName, _bucket " +
        `SETTINGS ${viewSettings}`,
      backfill:
        `INSERT INTO noemata_rollup_by_service__${suffix} ${select} WHERE ServiceName != '' AND ` +
        "TimeUnix >= fromUnixTimestamp64Milli(toInt64(0), 'UTC') AND TimeUnix < fromUnixTimestamp64Milli(toInt64(1000), 'UTC') " +
        `GROUP BY ServiceName, _bucket SETTINGS insert_deduplication_token = 'noemata_rollup_by_service__${suffix}:0:1000', ` +
        installerSettings,
      stable: `CREATE OR REPLACE VIEW noemata_rollup_by_service AS SELECT * FROM noemata_rollup_by_service__${suffix}`,
    });
  });

  it('adds the row scalars in a subquery per dependency level, each replacing the names it defines', () => {
    const table = parameterizedRelationOf('data', {
      ...TABLE,
      scalars: new Map([
        ...SCALARS,
        ['ServiceName', { title: 'Service', expression: 'lower(ServiceName)' }],
        ['IsCheckout', { title: 'Checkout', expression: "ServiceName = 'checkout'" }],
        ['Kind', { title: 'Kind', expression: "Attributes['kind']" }],
        [
          'Checkouts',
          { title: 'Checkouts', expression: "countIf(IsCheckout AND Kind = 'server')" },
        ],
      ]),
    });
    const result = shapeOf({ dimensions: ['ServiceName'], measures: ['Checkouts'] }, table);
    if ('refused' in result) {
      throw new Error(result.refused.join('\n'));
    }
    const view = renderRollupMaterializedView(result.shape).sql(1_000);
    expect(view.slice(view.indexOf(' FROM '), view.indexOf(' WHERE '))).toBe(
      " FROM (SELECT * EXCEPT (IsCheckout), ServiceName = 'checkout' AS IsCheckout FROM " +
        "(SELECT * EXCEPT (ServiceName, Kind), lower(ServiceName) AS ServiceName, Attributes['kind'] AS Kind " +
        'FROM otel_metrics))',
    );
  });
});
