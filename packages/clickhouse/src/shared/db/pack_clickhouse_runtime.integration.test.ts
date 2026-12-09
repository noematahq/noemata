import { afterAll, beforeAll, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { frameDocumentKind } from '@noemata/frames/shared/document/frame_document_kind.ts';
import { packFiles } from '@noemata/frames/shared/testing/pack_files.ts';
import { FrameViews } from '@noemata/frames/shared/testing/frame_views.ts';
import { UNSCOPED } from '@noemata/frames/shared/view/model/view_scope.ts';
import { renderCompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import {
  structuredQueryToNode,
  type NodeStructuredSelect,
} from '@noemata/sql/structured_query_to_node.ts';
import type { ViewInstanceNode } from '@noemata/frames/shared/view/model/view_instance_node.ts';
import { unroutedInstance } from '@noemata/frames/shared/testing/compile_view.ts';
import { MergedDocument } from '@noemata/frames/shared/document/merged_document.ts';
import { createTestClient } from '../testing/test_client.ts';
import { CLICKHOUSE_COMPILER } from '../testing/clickhouse_compiler_driver.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';
import { clickhouseViewDialect } from './query_compiler/lower_measures.ts';

/** A frame that imports the tables these tests read from the pack's views. */
const TEST_FRAME = JSON.stringify({
  view: {
    imports: {
      '@clickhouse/views/queries': { tables: ['queries'] },
      '@clickhouse/views/metrics': { tables: ['server_metrics'] },
      '@clickhouse/views/prometheus': { tables: ['prometheus_counters', 'prometheus_gauges'] },
    },
    tables: {},
  },
});
const prefix = `clickhouse_runtime_${crypto.randomUUID().replaceAll('-', '')}`;
const tables = {
  queries: `${prefix}_queries`,
  metrics: `${prefix}_metrics`,
  otlp: `${prefix}_otlp`,
};
const lifetime = new AbortController();
const start = Date.UTC(2026, 0, 1);
const at = (seconds: number) =>
  new Date(start + seconds * 1000).toISOString().replace('T', ' ').replace('Z', '');
let client: ClickHouseClientLike;
let instance: ViewInstanceNode;

beforeAll(async () => {
  client = createTestClient();
  await Promise.all([
    client.command({
      query: `CREATE TABLE ${tables.queries} (event_time DateTime('UTC'), type String, is_initial_query UInt8 DEFAULT 1, ProfileEvents Map(String, UInt64)) ENGINE = Memory`,
      abort_signal: lifetime.signal,
    }),
    client.command({
      query: `CREATE TABLE ${tables.metrics} (event_time DateTime('UTC'), hostname String, ProfileEvent_QueryParseMicroseconds UInt64, ProfileEvent_StatisticsCacheHits UInt64, ProfileEvent_StatisticsCacheMisses UInt64) ENGINE = Memory`,
      abort_signal: lifetime.signal,
    }),
    client.command({
      query: `CREATE TABLE ${tables.otlp} (TimeUnix DateTime64(9, 'UTC'), ServiceName String, ResourceAttributes Map(String, String), MetricName String, Attributes Map(String, String), Value Float64, AggregationTemporality UInt8, IsMonotonic Bool) ENGINE = Memory`,
      abort_signal: lifetime.signal,
    }),
  ]);
  const files = packFiles();
  const load = (name: string) =>
    MergedDocument.fromText(
      frameDocumentKind,
      (name === 'test' ? TEST_FRAME : files[`@frames/${name}.frame.json`]!)
        .replaceAll('otel_metrics_sum', tables.otlp)
        .replaceAll('otel_metrics_gauge', tables.otlp),
      { path: `@frames/${name}.frame.json`, cached: testInterning.cached },
    );
  // Map the `query_log` and `metric_log` inline views to the test tables.
  const inlineViews = new Map([
    ['query_log', { from: tables.queries }],
    ['metric_log', { from: tables.metrics }],
  ]);
  const view = await new FrameViews(
    async (ref) => load(ref),
    clickhouseViewDialect,
    () => inlineViews,
  ).view(load('test'));
  instance = unroutedInstance(view.parameterize(UNSCOPED));
});

afterAll(async () => {
  lifetime.abort();
  await Promise.all(
    Object.values(tables).map((table) => client.command({ query: `DROP TABLE ${table}` })),
  );
  await client.close();
});

async function query(select: NodeStructuredSelect) {
  const compiled = renderCompiledQuery(
    CLICKHOUSE_COMPILER.compile(instance, structuredQueryToNode(select), {
      timerange: { start, end: start + 121_000 },
    }),
    clickhouseDialect,
  );
  const response = await client.query({
    query: compiled.sql,
    query_params: compiled.parameters,
    format: 'JSONEachRow',
    abort_signal: lifetime.signal,
  });
  return response.json();
}

it('keeps missing query phases unknown and excludes start rows and failed queries from p95', async () => {
  await client.insert({
    table: tables.queries,
    format: 'JSONEachRow',
    abort_signal: lifetime.signal,
    values: [
      {
        event_time: at(1),
        type: 'QueryFinish',
        ProfileEvents: {
          QueryParseMicroseconds: 1000,
          QueryPlanOptimizeMicroseconds: 8000,
          LoadedStatisticsMicroseconds: 3000,
        },
      },
      {
        event_time: at(2),
        type: 'ExceptionWhileProcessing',
        ProfileEvents: { QueryParseMicroseconds: 9000 },
      },
      { event_time: at(3), type: 'QueryStart', ProfileEvents: { QueryParseMicroseconds: 999000 } },
    ],
  });
  expect(
    await query({
      from: 'queries',
      select: ['QueryParseMs', 'QueryPlanOptimizeMs', 'LoadedStatisticsMs'],
      order_by: 'event_time',
    }),
  ).toEqual([
    { QueryParseMs: 1, QueryPlanOptimizeMs: 8, LoadedStatisticsMs: 3 },
    { QueryParseMs: 9, QueryPlanOptimizeMs: null, LoadedStatisticsMs: null },
  ]);
  const [totals] = (await query({
    from: 'queries',
    select: ['QueryParseTotal', 'QueryParseP95', 'QueryAnalysisTotal', 'QueryAnalysisP95'],
  })) as Array<Record<string, number | null>>;
  expect(totals).toMatchObject({
    QueryParseTotal: 10,
    QueryAnalysisTotal: null,
    QueryAnalysisP95: null,
  });
  expect(totals!.QueryParseP95).toBeCloseTo(1, 1);
});

it('sums metric-log deltas directly', async () => {
  await client.insert({
    table: tables.metrics,
    format: 'JSONEachRow',
    abort_signal: lifetime.signal,
    values: [
      {
        event_time: at(0),
        hostname: 'one',
        ProfileEvent_QueryParseMicroseconds: 2000000,
        ProfileEvent_StatisticsCacheHits: 8,
        ProfileEvent_StatisticsCacheMisses: 2,
      },
      {
        event_time: at(30),
        hostname: 'one',
        ProfileEvent_QueryParseMicroseconds: 3000000,
        ProfileEvent_StatisticsCacheHits: 4,
        ProfileEvent_StatisticsCacheMisses: 1,
      },
    ],
  });
  expect(
    await query({
      from: 'server_metrics',
      select: ['QueryParseSeconds', 'StatisticsCacheHitRatio'],
    }),
  ).toEqual([{ QueryParseSeconds: 5, StatisticsCacheHitRatio: 0.8 }]);
});

it('separates scraped emitters and metric names before calculating counter increases', async () => {
  const series = (
    target: string,
    name: string,
    values: number[],
    temporality = 2,
    monotonic = true,
  ) =>
    values.map((value, index) => ({
      TimeUnix: at(index * 30),
      ServiceName: 'clickhouse',
      ResourceAttributes: { 'service.instance.id': target },
      MetricName: `ClickHouseProfileEvents_${name}`,
      Attributes: {},
      Value: value * 1e6,
      AggregationTemporality: temporality,
      IsMonotonic: monotonic,
    }));
  await client.insert({
    table: tables.otlp,
    format: 'JSONEachRow',
    abort_signal: lifetime.signal,
    values: [
      ...series('one', 'QueryParseMicroseconds', [10, 12, 15]),
      ...series('two', 'QueryParseMicroseconds', [100, 106, 112]),
      ...series('one', 'QueryAnalysisMicroseconds', [0, 20, 50]),
      ...series('delta', 'QueryParseMicroseconds', [0, 1000], 1),
      ...series('gauge', 'QueryParseMicroseconds', [0, 1000], 2, false),
      ...series('reset', 'QueryParseMicroseconds', [100, 105, 2, 4]),
    ],
  });
  expect(
    await query({
      from: 'prometheus_counters',
      select: ['ScrapeTarget', 'PrometheusQueryParseSeconds'],
      group_by: 'ScrapeTarget',
      order_by: 'ScrapeTarget',
    }),
  ).toEqual([
    { ScrapeTarget: 'one', PrometheusQueryParseSeconds: 5 },
    { ScrapeTarget: 'reset', PrometheusQueryParseSeconds: 7 },
    { ScrapeTarget: 'two', PrometheusQueryParseSeconds: 12 },
  ]);
  const [rate] = (await query({
    from: 'prometheus_counters',
    select: ['PrometheusQueryParseSecondsRate'],
    where: "ScrapeTarget != 'reset'",
  })) as Array<Record<string, number>>;
  expect(rate!.PrometheusQueryParseSecondsRate).toBeCloseTo(17 / 60, 8);
});

it('reads the latest cache size per target without adding repeated gauge samples', async () => {
  await client.insert({
    table: tables.otlp,
    format: 'JSONEachRow',
    abort_signal: lifetime.signal,
    values: [
      { target: 'one', second: 0, value: 100 },
      { target: 'one', second: 30, value: 20 },
      { target: 'two', second: 0, value: 50 },
      { target: 'two', second: 30, value: 50 },
    ].map(({ target, second, value }) => ({
      TimeUnix: at(second),
      ServiceName: 'clickhouse',
      ResourceAttributes: { 'service.instance.id': target },
      MetricName: 'ClickHouseMetrics_StatisticsCacheBytes',
      Attributes: {},
      Value: value,
      AggregationTemporality: 0,
      IsMonotonic: false,
    })),
  });
  expect(
    await query({ from: 'prometheus_gauges', select: ['PrometheusStatisticsCacheBytes'] }),
  ).toEqual([{ PrometheusStatisticsCacheBytes: 70 }]);
});
