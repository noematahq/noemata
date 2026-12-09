import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testMeasure } from '@noemata/frames/shared/testing/test_measure.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { ScalarFixture, TableFixture } from '@noemata/frames/shared/testing/view_fixtures.ts';
import { q, type QuerySelectNode } from '@noemata/sql/query_node.ts';
import type { InstalledRollup } from '@noemata/db/resources/installed_resources.ts';
import { NO_INSTALLED_RESOURCES } from '@noemata/db/resources/installed_resources.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { ResourcesFileDefinition } from '@noemata/frames-schema/db/resources/resources_file_definition.ts';
import type { DBQueryContext } from '@noemata/frames/shared/db/frame_runtime.ts';
import { InstanceStatement } from '@noemata/frames/shared/db/instance_statement.ts';
import { InstalledResourcesNode } from '@noemata/frames/shared/db/resources/installed_resources_node.ts';
import { ViewCompiler } from '@noemata/frames/shared/db/view_compiler.ts';
import { createFrameFixture } from '@noemata/frames/shared/testing/frame_fixture.ts';
import { TEST_NODE_HOST } from '@noemata/frames/shared/testing/test_node_host.ts';
import { ViewInstanceNode } from '@noemata/frames/shared/view/model/view_instance_node.ts';
import { renderCompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import { CLICKHOUSE_COMPILER_DRIVER } from '../../testing/clickhouse_compiler_driver.ts';
import { clickhouseColumnType } from '../clickhouse_column_type.ts';
import { clickhouseColumnCodec, clickhouseIndexType } from '../clickhouse_table_syntax.ts';
import { projectionItem } from '../clickhouse_resource_plan.ts';
import { clickhouseViewDialect } from '../query_compiler/lower_measures.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';
import { createTestClient } from '../../testing/test_client.ts';
import { parameterizedViewOf } from '../../testing/clickhouse_view_fixtures.ts';
import { clickhouseRollupShapes } from './rollup_plan.ts';
import {
  renderRollupBackfill,
  renderRollupMaterializedView,
  renderRollupStableView,
  renderRollupTarget,
} from './rollup_ddl.ts';
import type { ClickHouseRollupShape } from './rollup_shape.ts';
import { clickhouseRollupShape } from './rollup_shape.ts';

const MINUTE = 60_000;
/** The window every comparison reads, aligned to the 1m and 5m rollup grains. */
const WINDOW_START = Date.UTC(2026, 0, 1, 0, 0, 0);
const WINDOW_END = WINDOW_START + 120 * MINUTE;
/** Rows at or after this instant reach the rollups through their materialized views; earlier rows through the backfill. */
const CUTOVER = WINDOW_START + 70 * MINUTE;

const SCALARS: [string, ScalarFixture][] = [
  ['Device', { title: 'Device', expression: "Attributes['device']" }],
  // The target sorting key must accept nullable dimension values.
  ['Tier', { title: 'Tier', expression: "if(Duration > 480, 'slow', NULL)" }],
  ['Requests', { title: 'Requests', expression: "countIf(MetricName = 'span')" }],
  [
    'Errors',
    { title: 'Errors', expression: "countIf(MetricName = 'span' AND StatusCode = 'Error')" },
  ],
  ['ErrorRate', { title: 'Error rate', expression: 'Errors / Requests' }],
  ['MeanDuration', { title: 'Mean duration', expression: "avgIf(Duration, MetricName = 'span')" }],
  ['SlowestError', { title: 'Slowest error', expression: "maxIf(Duration, StatusCode = 'Error')" }],
  ['FastestSpan', { title: 'Fastest span', expression: "minIf(Duration, MetricName = 'span')" }],
  ['Callers', { title: 'Callers', expression: "uniqIf(Caller, MetricName = 'span')" }],
  ['Latency', { title: 'Latency', expression: "quantileIf(0.9)(Duration, MetricName = 'span')" }],
  [
    'MedianLatency',
    { title: 'Median latency', expression: "quantileIf(0.5)(Duration, MetricName = 'span')" },
  ],
  [
    'LastSpan',
    {
      title: 'Last span',
      expression: "argMaxIf(Duration, tuple(TimeUnix, Caller, Duration), MetricName = 'span')",
    },
  ],
  [
    'SlowErrorLast',
    {
      title: 'Last slow error',
      expression:
        "argMaxOrNullIf(Duration, tuple(TimeUnix, Caller, Duration), StatusCode = 'Error' AND Duration > 480)",
    },
  ],
  [
    'ErrorCallers',
    {
      title: 'Error callers',
      expression: "arraySort(groupUniqArrayIf(Caller, StatusCode = 'Error'))",
    },
  ],
  [
    'SlowErrorTotal',
    {
      title: 'Slow error time',
      expression: "sumIfOrNull(Duration, StatusCode = 'Error' AND Duration > 480)",
    },
  ],
  [
    'SpanSpread',
    {
      title: 'Span spread',
      expression:
        "arraySum(mapValues(maxMapIf(map(StatusCode, Duration), MetricName = 'span'))) - arraySum(mapValues(minMapIf(map(StatusCode, Duration), MetricName = 'span')))",
    },
  ],
  [
    'HeapSlotPeak',
    {
      title: 'Heap slot peak',
      // Every series reports once per 20-second slot, so each slot's sum adds all three series.
      expression:
        "arrayReduce('maxOrNull', (sumMapIf([toStartOfInterval(TimeUnix, INTERVAL 20 SECOND, 'UTC')], [Value], MetricName = 'heap')).2)",
    },
  ],
  [
    'Bytes',
    {
      title: 'Bytes',
      measure: testMeasure({
        counter: { value: 'Value', where: "MetricName = 'bytes'", temporality: 'cumulative' },
      }),
    },
  ],
  [
    'Ticks',
    {
      title: 'Ticks',
      measure: testMeasure({
        counter: { value: 'Value', where: "MetricName = 'ticks'", temporality: 'delta' },
      }),
    },
  ],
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
    'HeapMean',
    {
      title: 'Heap mean',
      measure: testMeasure({
        level: { value: 'Value', where: "MetricName = 'heap'", reduce: 'avg', combine: 'avg' },
      }),
    },
  ],
  [
    'HeapPeak',
    {
      title: 'Heap peak',
      measure: testMeasure({
        level: { value: 'Value', where: "MetricName = 'heap'", reduce: 'max', combine: 'max' },
      }),
    },
  ],
  [
    'HeapPeaks',
    {
      title: 'Heap peaks',
      measure: testMeasure({
        level: { value: 'Value', where: "MetricName = 'heap'", reduce: 'max', combine: 'sum' },
      }),
    },
  ],
  [
    'HeapTotalPeak',
    {
      title: 'Heap total peak',
      measure: testMeasure({
        level: { value: 'Value', where: "MetricName = 'heap'", reduce: 'sum', combine: 'max' },
      }),
    },
  ],
  [
    'HeapLow',
    {
      title: 'Heap low',
      measure: testMeasure({
        level: { value: 'Value', where: "MetricName = 'heap'", reduce: 'min', combine: 'min' },
      }),
    },
  ],
  [
    'Durations',
    {
      title: 'Durations',
      measure: testMeasure({
        distribution: {
          buckets: 'BucketCounts',
          bounds: 'ExplicitBounds',
          sum: 'Sum',
          min: 'Min',
          max: 'Max',
          temporality: 'delta',
          where: "MetricName = 'duration'",
        },
      }),
    },
  ],
  [
    'DurationP50',
    { title: 'p50', measure: testMeasure({ quantile: { of: 'Durations', at: 0.5 } }) },
  ],
  [
    'DurationCount',
    { title: 'Count', measure: testMeasure({ observations: { of: 'Durations' } }) },
  ],
  ['DurationMean', { title: 'Mean', measure: testMeasure({ mean: { of: 'Durations' } }) }],
  ['DurationMin', { title: 'Min', measure: testMeasure({ minimum: { of: 'Durations' } }) }],
  ['DurationMax', { title: 'Max', measure: testMeasure({ maximum: { of: 'Durations' } }) }],
  [
    'Waits',
    {
      title: 'Waits',
      measure: testMeasure({
        distribution: {
          buckets: 'BucketCounts',
          bounds: 'ExplicitBounds',
          sum: 'Sum',
          temporality: 'cumulative',
          where: "MetricName = 'wait'",
        },
      }),
    },
  ],
  ['WaitP90', { title: 'Wait p90', measure: testMeasure({ quantile: { of: 'Waits', at: 0.9 } }) }],
  ['WaitCount', { title: 'Wait count', measure: testMeasure({ observations: { of: 'Waits' } }) }],
  ['WaitMean', { title: 'Wait mean', measure: testMeasure({ mean: { of: 'Waits' } }) }],
  // Undeclared scalars whose required states are stored by the rollups.
  ['IsSpan', { title: 'Is span', expression: "MetricName = 'span'" }],
  [
    'Failures',
    { title: 'Failures', expression: "countIf(StatusCode = 'Error' AND MetricName = 'span')" },
  ],
  ['Spans', { title: 'Spans', expression: 'countIf(IsSpan)' }],
  ['FailureRate', { title: 'Failure rate', expression: 'Failures / Requests' }],
  [
    'SlowestFailure',
    { title: 'Slowest failure', expression: "maxIf(Duration, 'Error' = StatusCode)" },
  ],
  [
    'DurationP90',
    { title: 'p90', measure: testMeasure({ quantile: { of: 'Durations', at: 0.9 } }) },
  ],
  [
    'Latencies',
    {
      title: 'Latencies',
      measure: testMeasure({
        distribution: {
          buckets: 'BucketCounts',
          bounds: 'ExplicitBounds',
          sum: 'Sum',
          min: 'Min',
          max: 'Max',
          temporality: 'delta',
          where: "MetricName = 'duration'",
        },
      }),
    },
  ],
  [
    'LatencyP50',
    { title: 'Latency p50', measure: testMeasure({ quantile: { of: 'Latencies', at: 0.5 } }) },
  ],
  ['LatencyMin', { title: 'Latency min', measure: testMeasure({ minimum: { of: 'Latencies' } }) }],
  ['LatencyMax', { title: 'Latency max', measure: testMeasure({ maximum: { of: 'Latencies' } }) }],
  ['LatencyMean', { title: 'Latency mean', measure: testMeasure({ mean: { of: 'Latencies' } }) }],
  ['Timeouts', { title: 'Timeouts', expression: "countIf(StatusCode = 'Timeout')" }],
  ['FastestError', { title: 'Fastest error', expression: "minIf(Duration, StatusCode = 'Error')" }],
];

/** Readings with exact stored states. */
const EXACT = [
  'Requests',
  'Errors',
  'ErrorRate',
  'MeanDuration',
  'SlowestError',
  'FastestSpan',
  'Bytes',
  'Ticks',
  'Heap',
  'HeapMean',
  'HeapPeak',
  'HeapPeaks',
  'HeapTotalPeak',
  'HeapLow',
  'DurationP50',
  'DurationCount',
  'DurationMean',
  'DurationMin',
  'DurationMax',
  'WaitP90',
  'WaitCount',
  'WaitMean',
  'LastSpan',
  'SlowErrorLast',
  'SlowErrorTotal',
  'ErrorCallers',
  'SpanSpread',
  'HeapSlotPeak',
];
/** Readings stored as sketches and compared within a relative tolerance. */
const APPROXIMATE = ['Callers', 'Latency'];

const DIMENSIONS = ['ServiceName', 'MetricName', 'Attributes', 'StartTimeUnix', 'Tier'];

interface SampleRow {
  ServiceName: string;
  MetricName: string;
  Attributes: Record<string, string>;
  TimeUnix: string;
  StartTimeUnix: string;
  Value: number;
  StatusCode: string;
  Duration: number;
  Caller: string;
  BucketCounts: number[];
  ExplicitBounds: number[];
  Sum: number;
  Min: number;
  Max: number;
}

function timestamp(ms: number): string {
  return new Date(ms).toISOString().replace('T', ' ').replace('Z', '');
}

function row(fields: Partial<SampleRow> & Pick<SampleRow, 'MetricName' | 'TimeUnix'>): SampleRow {
  return {
    ServiceName: 'checkout',
    Attributes: {},
    StartTimeUnix: timestamp(WINDOW_START - 180 * MINUTE),
    Value: 0,
    StatusCode: 'Ok',
    Duration: 0,
    Caller: '',
    BucketCounts: [],
    ExplicitBounds: [],
    Sum: 0,
    Min: 0,
    Max: 0,
    ...fields,
  };
}

/** Creates samples around the test window, including counter and histogram resets. */
function samples(): SampleRow[] {
  const rows: SampleRow[] = [];
  const first = WINDOW_START - 10 * MINUTE;
  const last = WINDOW_END + 10 * MINUTE;
  const reset = WINDOW_START + 47 * MINUTE + 17_000;
  const born = WINDOW_START + 30 * MINUTE;
  for (const [service, device, offset] of [
    ['checkout', 'a', 0],
    ['checkout', 'b', 7_000],
    ['cart', 'a', 3_000],
  ] as const) {
    let bytes = 1_000;
    let epochBytes = 0;
    let epoch = timestamp(WINDOW_START - 180 * MINUTE);
    let wait = [5, 3, 1, 0];
    let waitSum = 40;
    for (let k = 0, at = first + offset; at < last; k++, at += 20_000) {
      const attributes = { device };
      if (device === 'b' && service === 'checkout' && at < born) {
        continue;
      }
      if (device === 'b' && service === 'checkout' && epochBytes === 0) {
        epoch = timestamp(born);
      }
      if (device === 'a' && service === 'checkout' && at >= reset && epoch !== timestamp(reset)) {
        epoch = timestamp(reset);
        bytes = 0;
        wait = [0, 0, 0, 0];
        waitSum = 0;
      }
      bytes += (k % 7) + 1;
      epochBytes += 1;
      wait = wait.map((count, index) => count + ((k + index) % 3));
      waitSum += (k % 11) + 2;
      const common = { ServiceName: service, Attributes: attributes, TimeUnix: timestamp(at) };
      rows.push(
        row({ ...common, MetricName: 'bytes', StartTimeUnix: epoch, Value: bytes }),
        row({ ...common, MetricName: 'ticks', Value: k % 5 }),
        row({
          ...common,
          MetricName: 'heap',
          Value: 500 + ((k * 37) % 91) - (device === 'b' ? 200 : 0),
        }),
        row({
          ...common,
          MetricName: 'duration',
          BucketCounts: [k % 3, k % 4, 1, k % 2],
          ExplicitBounds: [10, 100, 1000],
          Sum: k * 3,
          Min: k % 10,
          Max: 100 + (k % 50),
        }),
        row({
          ...common,
          MetricName: 'wait',
          StartTimeUnix: epoch,
          BucketCounts: wait,
          ExplicitBounds: [1, 5, 25],
          Sum: waitSum,
        }),
        row({
          ...common,
          MetricName: 'span',
          StatusCode: k % 4 === 0 ? 'Error' : 'Ok',
          Duration: (k * 37) % 500,
          Caller: `caller-${k % 13}`,
        }),
      );
    }
  }
  return rows;
}

describe('rollups (ClickHouse integration)', () => {
  let client: ClickHouseClientLike;
  let source = '';
  let rollup: ClickHouseRollupShape;
  let cascade: ClickHouseRollupShape;
  let binding: TableFixture;

  beforeAll(async () => {
    client = createTestClient({ sessionId: 'rollups' });
    source = `otel_rollup_source_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    await client.command({
      query: `CREATE TABLE ${source} (
        ServiceName LowCardinality(String), MetricName LowCardinality(String),
        Attributes Map(String, String), TimeUnix DateTime64(9, 'UTC'),
        StartTimeUnix DateTime64(9, 'UTC'), Value Float64, StatusCode String,
        Duration Float64, Caller String, BucketCounts Array(UInt64),
        ExplicitBounds Array(Float64), Sum Float64, Min Float64, Max Float64
      ) ENGINE = MergeTree ORDER BY (ServiceName, MetricName, TimeUnix)`,
    });

    binding = {
      table: source,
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
    const view = parameterizedViewOf({ metrics: binding });
    const metrics = view.relations.get('metrics')!;

    const base = clickhouseRollupShape({
      namespace: 'noemata_test',
      name: 'by_series',
      rollup: {
        grain: '1m',
        dimensions: DIMENSIONS,
        measures: [...EXACT, ...APPROXIMATE, 'MedianLatency'],
        retention: '400d',
      },
      table: metrics,
    });
    if ('refused' in base) {
      throw new Error(base.refused.join('\n'));
    }
    rollup = base.shape;
    const coarse = clickhouseRollupShape({
      namespace: 'noemata_test',
      name: 'by_series_5m',
      rollup: {
        grain: '5m',
        dimensions: DIMENSIONS,
        measures: [...EXACT, ...APPROXIMATE, 'MedianLatency'],
        finer: 'by_series',
      },
      table: metrics,
      source: rollup,
    });
    if ('refused' in coarse) {
      throw new Error(coarse.refused.join('\n'));
    }
    cascade = coarse.shape;

    const all = samples();
    const late = (row: SampleRow, at: number) =>
      row.MetricName === 'bytes' && row.TimeUnix === timestamp(at);
    const lateBefore = WINDOW_START + 20 * MINUTE + 20_000;
    const lateAfter = WINDOW_START + 90 * MINUTE + 20_000;
    const isLate = (row: SampleRow) => late(row, lateBefore) || late(row, lateAfter);
    const before = all.filter((row) => row.TimeUnix < timestamp(CUTOVER) && !isLate(row));
    const after = all.filter((row) => row.TimeUnix >= timestamp(CUTOVER) && !isLate(row));
    expect(all.filter(isLate)).toHaveLength(2);

    await insert(before);
    for (const query of [
      renderRollupTarget(rollup).sql,
      renderRollupMaterializedView(rollup).sql(CUTOVER),
      renderRollupTarget(cascade).sql,
      renderRollupMaterializedView(cascade).sql(CUTOVER),
    ]) {
      await client.command({ query });
    }
    // Disable merges to keep each inserted row visible during reads.
    for (const target of [rollup.target, cascade.target]) {
      await client.command({ query: `SYSTEM STOP MERGES ${target}` });
    }
    // Insert three batches and place late rows in occupied buckets.
    const third = Math.ceil(after.length / 3);
    for (let i = 0; i < after.length; i += third) {
      await insert(after.slice(i, i + third));
    }
    await insert(all.filter(isLate));

    const chunks: [number, number][] = [];
    for (let from = WINDOW_START - 60 * MINUTE; from < CUTOVER; from += 30 * MINUTE) {
      chunks.push([from, Math.min(from + 30 * MINUTE, CUTOVER)]);
    }
    // The second chunk runs twice: its token drops the retry.
    for (const [fromMs, toMs] of [...chunks, chunks[1]!]) {
      await client.command({ query: renderRollupBackfill(rollup).sql({ fromMs, toMs }) });
    }
    for (const [fromMs, toMs] of chunks) {
      await client.command({ query: renderRollupBackfill(cascade).sql({ fromMs, toMs }) });
    }
    await client.command({ query: renderRollupStableView(rollup).sql });
  });

  afterAll(async () => {
    for (const statement of [
      `DROP VIEW IF EXISTS ${cascade?.materializedView}`,
      `DROP VIEW IF EXISTS ${rollup?.materializedView}`,
      `DROP VIEW IF EXISTS ${rollup?.stable}`,
      `DROP TABLE IF EXISTS ${cascade?.target}`,
      `DROP TABLE IF EXISTS ${rollup?.target}`,
      `DROP TABLE IF EXISTS ${source}`,
    ]) {
      if (source) {
        await client.command({ query: statement });
      }
    }
    await client.close();
  });

  async function insert(values: SampleRow[]): Promise<void> {
    await client.insert({ table: source, values, format: 'JSONEachRow' });
  }

  async function rows(
    sql: string,
    params?: Record<string, unknown>,
  ): Promise<Record<string, unknown>[]> {
    const result = await client.query({ query: sql, query_params: params, format: 'JSONEachRow' });
    return (await result.json()) as Record<string, unknown>[];
  }

  it('deduplicates a retried backfill chunk', async () => {
    const counted = await rows(
      `SELECT sum(Requests__0) AS n FROM ${rollup.target} WHERE _bucket < fromUnixTimestamp64Milli(toInt64(${CUTOVER}), 'UTC')`,
    );
    const expected = samples().filter(
      (sample) => sample.MetricName === 'span' && sample.TimeUnix < timestamp(CUTOVER),
    ).length;
    expect(Number(counted[0]!.n)).toBe(expected);
  });

  it('stores one sketch for the quantile levels of one argument', async () => {
    const columns = await rows(
      `SELECT name FROM system.columns WHERE table = '${rollup.target}' AND type LIKE 'AggregateFunction(quantileDD%' ORDER BY name`,
    );
    expect(columns).toEqual([{ name: 'Latency__0' }]);
  });

  /** Raw aggregates over the source and the same aggregates merged from a target's stored states. */
  const MEASURES: ReadonlyArray<[name: string, raw: string, stored: string]> = [
    ['Requests', "countIf(MetricName = 'span')", 'sum(Requests__0)'],
    ['Errors', "countIf(MetricName = 'span' AND StatusCode = 'Error')", 'sum(Errors__0)'],
    [
      'MeanDuration',
      "round(avgIf(Duration, MetricName = 'span'), 6)",
      'round(sum(MeanDuration__0_sum) / sum(MeanDuration__0_count), 6)',
    ],
    ['SlowestError', "maxIf(Duration, StatusCode = 'Error')", 'max(SlowestError__0).2'],
    ['FastestSpan', "minIf(Duration, MetricName = 'span')", 'min(FastestSpan__0).2'],
    [
      'SlowErrorTotal',
      "sumIfOrNull(Duration, StatusCode = 'Error' AND Duration > 480)",
      'if(sum(SlowErrorTotal__0_count) = 0, NULL, sum(SlowErrorTotal__0))',
    ],
    [
      'LastSpan',
      "argMaxIf(Duration, tuple(TimeUnix, Caller, Duration), MetricName = 'span')",
      'argMaxMerge(LastSpan__0)',
    ],
    [
      'ErrorCallers',
      "arraySort(groupUniqArrayIf(Caller, StatusCode = 'Error'))",
      'arraySort(groupUniqArrayMerge(ErrorCallers__0))',
    ],
    ['Callers', "uniqExactIf(Caller, MetricName = 'span')", 'uniqCombinedMerge(Callers__0)'],
    [
      'HeapSlotPeak',
      "arrayReduce('maxOrNull', (sumMapIf([toStartOfInterval(TimeUnix, INTERVAL 20 SECOND, 'UTC')], [Value], MetricName = 'heap')).2)",
      "arrayReduce('maxOrNull', (sumMapMerge(HeapSlotPeak__0)).2)",
    ],
  ];

  it.each(['rollup', 'cascade'] as const)(
    'stores in the %s target the measures the source table computes over the window',
    async (variant) => {
      const { target } = variant === 'rollup' ? rollup : cascade;
      const select = (expressions: (measure: (typeof MEASURES)[number]) => string) =>
        MEASURES.map((measure) => `${expressions(measure)} AS ${measure[0]}`).join(', ');
      const bounds = (column: string) =>
        `${column} >= fromUnixTimestamp64Milli(toInt64(${WINDOW_START}), 'UTC') AND ` +
        `${column} < fromUnixTimestamp64Milli(toInt64(${WINDOW_END}), 'UTC')`;
      const [raw, stored] = await Promise.all([
        rows(
          `SELECT ServiceName, ${select(([, expression]) => expression)} FROM ${source} ` +
            `WHERE ServiceName != '' AND ${bounds('TimeUnix')} GROUP BY ServiceName ORDER BY ServiceName`,
        ),
        rows(
          `SELECT ServiceName, ${select(([, , expression]) => expression)} FROM ${target} ` +
            `WHERE ${bounds('_bucket')} GROUP BY ServiceName ORDER BY ServiceName`,
        ),
      ]);
      expect(raw.map(({ ServiceName }) => ServiceName)).toEqual(['cart', 'checkout']);
      expect(stored).toEqual(raw);
    },
  );

  it('reads the target through the stable view', async () => {
    const [stable, target] = await Promise.all([
      rows(`SELECT count() AS n FROM ${rollup.stable}`),
      rows(`SELECT count() AS n FROM ${rollup.target}`),
    ]);
    expect(stable).toEqual(target);
  });
});

/** A store whose `spans` table reads `source` and declares a rollup with a 1m and a 5m variant. */
async function routingStore(source: string) {
  const files = {
    '@frames/routing/spans.frame.json': {
      view: {
        tables: {
          spans: {
            table: {
              from: source,
              timestamp: 'Timestamp',
              with: {
                Requests: 'count()',
                Errors: "countIf(StatusCode = 'Error')",
                ErrorRate: 'Errors / Requests',
              },
            },
          },
        },
      },
    } satisfies FrameDefinition,
    '@frames/routing/spans/acceleration.resources.json': {
      resources: {
        red: {
          enabled: true,
          rollup: {
            from: 'spans',
            dimensions: ['ServiceName'],
            measures: ['ErrorRate', 'Requests'],
            variants: { '1m': { grain: '1m' }, '5m': { grain: '5m' } },
          },
        },
      },
    } satisfies ResourcesFileDefinition,
  };
  const fixture = await createFrameFixture(files);
  return fixture.store({
    dialect: clickhouseViewDialect,
    resources: {
      deployment: ROUTING_DRIVER.deployment,
      dialect: clickhouseViewDialect,
      supports: () => ({ ok: true }),
      projectionItem,
      columnType: clickhouseColumnType,
      columnCodec: clickhouseColumnCodec,
      indexType: clickhouseIndexType,
    },
  });
}

/** The compiler driver of the routing tests, whose rollup targets live in the session's database. */
const ROUTING_DRIVER = { ...CLICKHOUSE_COMPILER_DRIVER, deployment: 'default' };

describe('rollup routing (ClickHouse integration)', () => {
  let client: ClickHouseClientLike;
  let source = '';
  const shapes: ClickHouseRollupShape[] = [];
  let store: Awaited<ReturnType<typeof routingStore>>;
  let instance: ViewInstanceNode;
  let raw: ViewCompiler;
  let routed: ViewCompiler;

  beforeAll(async () => {
    client = createTestClient({ sessionId: 'rollups' });
    source = `otel_routing_source_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    await client.command({
      query: `CREATE TABLE ${source} (
        Timestamp DateTime64(9, 'UTC'), ServiceName LowCardinality(String), StatusCode String
      ) ENGINE = MergeTree ORDER BY (ServiceName, Timestamp)`,
    });
    const values: { Timestamp: string; ServiceName: string; StatusCode: string }[] = [];
    for (let at = WINDOW_START - 30 * MINUTE; at < WINDOW_END + 30 * MINUTE; at += 7_000) {
      const k = Math.floor((at - WINDOW_START) / 7_000);
      values.push({
        Timestamp: timestamp(at),
        ServiceName: k % 3 === 0 ? 'cart' : 'checkout',
        StatusCode: k % 5 === 0 ? 'Error' : 'Ok',
      });
    }
    await client.insert({ table: source, values, format: 'JSONEachRow' });

    store = await routingStore(source);
    const { tables, views } = await store.resourceDeclarations();
    const declarations = new Map(
      [...tables.values()].flat().map((declaration) => [declaration.name, declaration]),
    );
    const derived = clickhouseRollupShapes(
      { deployment: ROUTING_DRIVER.deployment, tables: views, declarations },
      ROUTING_DRIVER.deployment,
    );
    const installed: InstalledRollup[] = [];
    for (const [name, result] of derived) {
      if (!('shape' in result)) {
        throw new Error(result.refused.join('\n'));
      }
      const { shape } = result;
      shapes.push(shape);
      await client.command({ query: renderRollupTarget(shape).sql });
      await client.command({
        query: renderRollupBackfill(shape).sql({
          fromMs: WINDOW_START - 60 * MINUTE,
          toMs: WINDOW_END + 60 * MINUTE,
        }),
      });
      installed.push({
        table: shape.target,
        name: shape.stable,
        hash: shape.hash.slice(0, 8),
        grainMs: shape.grainMs,
        nullableColumns: new Set(),
        dimensions: shape.dimensions.map(({ name: dimension, expression }) => ({
          name: dimension,
          expression,
        })),
        measures: new Set(shape.measures.keys()),
        from: null,
        ready: true,
        retired: false,
        covered: { fromMs: WINDOW_START - 60 * MINUTE, toMs: WINDOW_END + 60 * MINUTE },
        retentionMs: null,
        definition: shape.definition,
        owner: { declaration: name, frame_id: 'routing/spans' },
      });
    }
    const node = new InstalledResourcesNode({ ...NO_INSTALLED_RESOURCES, rollups: installed });
    const { invocation } = await store.resolveRouteView({
      frame: { id: 'routing/spans', query: {} },
    });
    instance = new ViewInstanceNode(invocation, null, TEST_NODE_HOST);
    const now = () => WINDOW_END + 60 * MINUTE;
    raw = new ViewCompiler({ ...ROUTING_DRIVER }, () => undefined, { now });
    routed = new ViewCompiler(ROUTING_DRIVER, (table) => (table === source ? node : undefined), {
      now,
    });
  });

  afterAll(async () => {
    store?.dispose();
    for (const shape of shapes) {
      await client.command({ query: `DROP TABLE IF EXISTS ${shape.target}` });
    }
    if (source) {
      await client.command({ query: `DROP TABLE IF EXISTS ${source}` });
    }
    await client.close();
  });

  /** The rows of `sql` compiled by `compiler` under `context`, and the rollup it read. */
  async function read(compiler: ViewCompiler, sql: string, context: DBQueryContext) {
    const template = q.template(
      'select',
      {},
      () => clickhouseDialect.parseOrThrow(q.uncached, sql) as QuerySelectNode,
    );
    const compiled = compiler.compileStatement(
      instance,
      new InstanceStatement(template.bind({})),
      context,
    );
    const rendered = renderCompiledQuery(compiled, clickhouseDialect);
    const result = await client.query({
      query: rendered.sql,
      query_params: rendered.parameters,
      format: 'JSONEachRow',
    });
    const read = compiled.resources.uses.find((use) => 'rollup' in use);
    return {
      rows: (await result.json()) as Record<string, unknown>[],
      read: read !== undefined && 'rollup' in read ? read.rollup.edges : null,
    };
  }

  const THRESHOLD =
    'SELECT ServiceName, ErrorRate, Requests FROM spans GROUP BY ServiceName ORDER BY ServiceName';
  const BUCKETED =
    'SELECT ServiceName, _time_bucket, Requests FROM spans GROUP BY ServiceName, _time_bucket ' +
    'ORDER BY ServiceName, _time_bucket';

  it.each([
    ['aligned', WINDOW_START, WINDOW_END, 'none'],
    ['starting inside a bucket', WINDOW_START + 17_000, WINDOW_END, 'start'],
    ['ending inside a bucket', WINDOW_START, WINDOW_END - 23_000, 'end'],
    ['starting and ending inside a bucket', WINDOW_START + 17_000, WINDOW_END - 23_000, 'both'],
  ] as const)(
    'a threshold-like level returns the rows of the raw table for a window %s',
    async (_label, start, end, edges) => {
      const context: DBQueryContext = { timerange: { start, end } };
      const [fromTable, fromRollup] = await Promise.all([
        read(raw, THRESHOLD, context),
        read(routed, THRESHOLD, context),
      ]);
      expect(fromTable.read).toBe(null);
      expect(fromRollup.read).toBe(edges);
      expect(fromTable.rows.length).toBe(2);
      expect(fromRollup.rows).toEqual(fromTable.rows);
    },
  );

  it('a bucketed level returns the rows of the raw table for a window with raw edges', async () => {
    const interval = { value: 10, unit: 'minutes' as const };
    const context: DBQueryContext = {
      timerange: { start: WINDOW_START + 17_000, end: WINDOW_END - 23_000 },
      resolution: { interval },
      interval,
    };
    const [fromTable, fromRollup] = await Promise.all([
      read(raw, BUCKETED, context),
      read(routed, BUCKETED, context),
    ]);
    expect(fromRollup.read).toBe('both');
    expect(fromTable.rows.length).toBeGreaterThan(10);
    expect(fromRollup.rows).toEqual(fromTable.rows);
  });
});
