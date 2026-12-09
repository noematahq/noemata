import type { DBQueryContext } from '@noemata/frames/shared/db/frame_runtime.ts';
import type { PageRuntime } from '@noemata/frames/shared/db/frame_resolver.ts';
import { TIME_BUCKET } from '@noemata/frames/shared/db/frame_runtime.ts';
import {
  compileMockNode,
  createMockFrameRuntime,
  renderMockNode,
} from '@noemata/frames/shared/blocks/nodes/testing/create_mock_db_runtime.ts';
import { applyTimerangeTransform } from '@noemata/std/timerange/apply_timerange_transform.ts';
import { bucketIntervalFrom, intervalToMs } from '@noemata/std/timerange/timerange_utils.ts';
import { q, type QueryNode, type QueryTableNode } from '@noemata/sql/query_node.ts';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import {
  parameterizedViewOf,
  type ScalarFixture,
} from '@noemata/frames/shared/testing/view_fixtures.ts';
import type { ParameterizedViewNode } from '@noemata/frames/shared/view/model/parameterized_view_node.ts';
import { testMeasure } from '@noemata/frames/shared/testing/test_measure.ts';
import type { ViewMeasure } from '@noemata/frames-schema/view/measure/measure.ts';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import type { QueryOptions } from '@noemata/frames/shared/db/query_options.ts';
import { Table } from '@noemata/table/table.ts';

/** A measure of the story's view. */
export interface FixtureMeasure {
  table: string;
  kind: 'counter' | 'rate' | 'level' | 'quantile' | 'sli';
  format: 'number' | 'bytes' | 'percent' | 'duration';
  name: string;
  title: string;
}

const HTTP = ['ServiceName', 'HttpRoute', 'HttpStatusCode'];
const RPC = ['ServiceName', 'RpcMethod'];
const POD = ['K8sNamespaceName', 'K8sPodName', 'K8sNodeName'];
const HOST = ['HostName', 'State'];
const PROCESS = ['ServiceName', 'HostName'];

/** The `timeseries.identity` of each view table. */
const TABLE_IDENTITY: Record<string, readonly string[]> = {
  http_metrics: HTTP,
  rpc_metrics: RPC,
  pod_metrics: POD,
  host_metrics: HOST,
  process_metrics: PROCESS,
  kafka_metrics: ['Topic'],
  node_metrics: ['K8sNodeName'],
  namespace_metrics: ['K8sNamespaceName'],
  service_metrics: ['ServiceName'],
};

function measure(
  table: string,
  kind: FixtureMeasure['kind'],
  format: FixtureMeasure['format'],
  name: string,
  title: string,
): FixtureMeasure {
  return { table, kind, format, name, title };
}

/** Example measures for OTel Collector metric tables with different series identities. */
export const MEASURES: readonly FixtureMeasure[] = [
  measure('http_metrics', 'quantile', 'duration', 'HttpP95', 'HTTP duration p95'),
  measure('http_metrics', 'quantile', 'duration', 'HttpP99', 'HTTP duration p99'),
  measure('http_metrics', 'quantile', 'bytes', 'HttpBodyP95', 'HTTP body size p95'),
  measure('rpc_metrics', 'quantile', 'duration', 'RpcP95', 'RPC duration p95'),
  measure('rpc_metrics', 'quantile', 'duration', 'RpcP99', 'RPC duration p99'),
  measure('process_metrics', 'quantile', 'duration', 'GcP95', 'GC pause p95'),
  measure('http_metrics', 'sli', 'percent', 'HttpFastRatio', 'HTTP under 500 ms'),
  measure('rpc_metrics', 'sli', 'percent', 'RpcFastRatio', 'RPC under 100 ms'),
  measure('http_metrics', 'sli', 'percent', 'HttpAvailability', 'HTTP availability'),
  measure('rpc_metrics', 'sli', 'percent', 'RpcAvailability', 'RPC availability'),
  measure('http_metrics', 'rate', 'number', 'HttpRate', 'HTTP requests / s'),
  measure('rpc_metrics', 'rate', 'number', 'RpcRate', 'RPC requests / s'),
  measure('pod_metrics', 'rate', 'bytes', 'PodNetRxRate', 'Pod network received / s'),
  measure('pod_metrics', 'rate', 'bytes', 'PodNetTxRate', 'Pod network sent / s'),
  measure('host_metrics', 'rate', 'bytes', 'DiskRate', 'Disk throughput / s'),
  measure('host_metrics', 'rate', 'number', 'DiskOpsRate', 'Disk operations / s'),
  measure('host_metrics', 'rate', 'bytes', 'NetRate', 'Host network / s'),
  measure('kafka_metrics', 'rate', 'number', 'KafkaInRate', 'Kafka messages in / s'),
  measure('pod_metrics', 'rate', 'number', 'ThrottleRate', 'CPU throttling / s'),
  measure('http_metrics', 'counter', 'number', 'HttpErrors', 'HTTP errors'),
  measure('rpc_metrics', 'counter', 'number', 'RpcErrors', 'RPC errors'),
  measure('pod_metrics', 'counter', 'number', 'PodRestarts', 'Pod restarts'),
  measure('host_metrics', 'counter', 'number', 'NetErrors', 'Host network errors'),
  measure('kafka_metrics', 'counter', 'number', 'KafkaLagged', 'Kafka lagged messages'),
  measure('pod_metrics', 'level', 'percent', 'PodCpu', 'Pod CPU'),
  measure('pod_metrics', 'level', 'bytes', 'PodMemory', 'Pod memory'),
  measure('pod_metrics', 'level', 'bytes', 'PodFilesystem', 'Pod filesystem'),
  measure('node_metrics', 'level', 'percent', 'NodeCpu', 'Node CPU'),
  measure('node_metrics', 'level', 'bytes', 'NodeMemory', 'Node memory free'),
  measure('namespace_metrics', 'level', 'number', 'Replicas', 'Available replicas'),
  measure('host_metrics', 'level', 'percent', 'HostCpu', 'Host CPU'),
  measure('host_metrics', 'level', 'bytes', 'HostMemory', 'Host memory'),
  measure('host_metrics', 'level', 'bytes', 'HostFilesystem', 'Host filesystem'),
  measure('host_metrics', 'level', 'number', 'Load', 'Load average'),
  measure('process_metrics', 'level', 'percent', 'ProcessCpu', 'Process CPU'),
  measure('process_metrics', 'level', 'bytes', 'ProcessMemory', 'Process memory'),
  measure('process_metrics', 'level', 'number', 'ProcessThreads', 'Process threads'),
  measure('service_metrics', 'level', 'number', 'ActiveRequests', 'Active requests'),
  measure('kafka_metrics', 'level', 'number', 'KafkaLag', 'Kafka consumer lag'),
  measure('service_metrics', 'level', 'number', 'DbConnections', 'DB connections'),
];

/** Returns a test measure definition for `kind`; the story does not lower its placeholder operands. */
function definition(kind: FixtureMeasure['kind']): ViewMeasure {
  switch (kind) {
    case 'counter':
      return { counter: { value: 'Value', temporality: 'cumulative' } };
    case 'rate':
      return { rate: { of: 'Value' } };
    case 'level':
      return { level: { value: 'Value', combine: 'sum' } };
    case 'quantile':
      return { quantile: { of: 'Histogram', at: 0.95 } };
    case 'sli':
      return { sli: { good: 'Good', total: 'Total' } };
  }
}

/** The view of {@link TABLE_IDENTITY}, with `measures` declared on their tables. */
function metricsView(measures: readonly FixtureMeasure[]): ParameterizedViewNode {
  return parameterizedViewOf(
    Object.fromEntries(
      Object.entries(TABLE_IDENTITY).map(([table, identity]) => [
        table,
        {
          table,
          timestamp: testInterning.cached.syntax.expression('TimeUnix'),
          timeseries: {
            identity: identity.map((name) => testInterning.cached.syntax.expression(name)),
          },
          scalars: new Map<string, ScalarFixture>(
            measures
              .filter((row) => row.table === table)
              .map((row) => [
                row.name,
                {
                  measure: testMeasure(definition(row.kind)),
                  title: row.title,
                  format: row.format,
                },
              ]),
          ),
        },
      ]),
    ),
  );
}

const DIMENSION_VALUES: Record<string, readonly string[]> = {
  ServiceName: ['frontend', 'cart', 'checkout', 'payment', 'shipping', 'recommendation'],
  HttpRoute: ['/api/cart', '/api/checkout', '/api/products', '/health'],
  HttpStatusCode: ['200', '304', '404', '500'],
  RpcMethod: ['GetCart', 'PlaceOrder', 'Charge', 'GetQuote'],
  K8sNamespaceName: ['otel-demo', 'noemata', 'clickhouse'],
  K8sPodName: ['frontend-7c9f', 'cart-54bd', 'checkout-66d2', 'clickhouse-0', 'kafka-0'],
  K8sNodeName: ['pool-a-1', 'pool-a-2', 'pool-ch-1'],
  HostName: ['pool-a-1', 'pool-a-2', 'pool-ch-1'],
  State: ['used', 'free', 'cached'],
  Topic: ['orders', 'payments', 'telemetry'],
};

const MAGNITUDE: Record<FixtureMeasure['format'], number> = {
  number: 240,
  bytes: 6e7,
  percent: 0.55,
  duration: 180,
};

function hash(text: string): number {
  let value = 2166136261;
  for (let index = 0; index < text.length; index++) {
    value = Math.imul(value ^ text.charCodeAt(index), 16777619);
  }
  return value >>> 0;
}

/** Generates positive wave values with noise determined by the seed. */
function wave(seed: string, row: FixtureMeasure, length: number): number[] {
  const phase = (hash(seed) % 628) / 100;
  const cycles = 1 + (hash(`${seed}cycles`) % 300) / 100;
  const size = MAGNITUDE[row.format] * (0.4 + (hash(`${seed}size`) % 100) / 100);
  return Array.from({ length }, (_, index) => {
    const noise = (hash(`${seed}${index}`) % 100) / 100 - 0.5;
    const value =
      size * (1 + 0.3 * Math.sin((index / length) * 6.28 * cycles + phase) + 0.15 * noise);
    return row.format === 'percent' ? Math.min(value, 1) : value;
  });
}

const WINDOW_MARKER = /mock_window\((\d+), (\d+), (\d+), (\d+)\)/;

/**
 * Adds a `mock_window(start, end, shift, bucket width)` predicate to queries
 * that read a metric table and have a timerange.
 */
function compileWithWindow(query: QueryNode, context: DBQueryContext | undefined) {
  const { timerange, transform } = context ?? {};
  const compiled = compileMockNode(query);
  const reads = Object.keys(TABLE_IDENTITY).some((table) =>
    new RegExp(`\\bFROM ${table}\\b`).test(renderMockNode(compiled.node).sql),
  );
  const interval = context === undefined ? undefined : bucketIntervalFrom(context);
  if (timerange === undefined || interval === undefined || !reads) {
    return compiled;
  }
  const { start, end } =
    transform === undefined ? timerange : applyTimerangeTransform(timerange, transform);
  return compileMockNode(
    q.uncached.select({
      items: [q.uncached.selectStar()],
      from: query as QueryTableNode,
      where: q.uncached.syntax.expression(
        `mock_window(${start}, ${end}, ${timerange.start - start}, ${intervalToMs(interval)})`,
      ),
    }),
  );
}

function metricsTable(sql: string): Table {
  const row = MEASURES.find(({ name }) => new RegExp(`\\b${name}\\b`).test(sql));
  if (row === undefined) {
    throw new Error(`The mock database has no measure for: ${sql}`);
  }
  const window = WINDOW_MARKER.exec(sql);
  if (window === null) {
    throw new Error(`The mock database has no window for: ${sql}`);
  }
  const [start, end, shift, width] = window.slice(1).map(Number);
  const first = Math.floor(start / width) * width;
  const buckets = Array.from(
    { length: Math.ceil((end - first) / width) },
    (_, index) => new Date(first + index * width),
  );
  const dimension = TABLE_IDENTITY[row.table]?.find((name) =>
    new RegExp(`GROUP BY.*\\b${name}\\b`, 's').test(sql),
  );
  const series = dimension === undefined ? [null] : (DIMENSION_VALUES[dimension] ?? []);
  const rows = series.flatMap((value) => {
    const values = wave(`${row.name}${value ?? ''}${shift}`, row, buckets.length);
    return buckets.map((bucket, index) => ({
      [TIME_BUCKET]: bucket,
      ...(dimension !== undefined && { [dimension]: value }),
      Value: values[index],
    }));
  });
  return Table.fromDocuments(rows);
}

/** Filters the external measures table using the selected measure names. */
function selectedMeasures(
  options: QueryOptions | undefined,
  parameters: Record<string, unknown> | undefined,
): Table {
  const [source] = options?.data?.values() ?? [];
  if (source === undefined) {
    throw new Error('The mock database expected the measures as an external table');
  }
  const selected = JSON.parse(String(parameters?.selected_json)) as string[];
  return Table.fromDocuments(
    source.toRecords().filter((row) => selected.includes(String(row.Name))),
  );
}

/**
 * Creates a frame runtime over a view that declares `measures`. Its database
 * generates series for {@link MEASURES} from the measure and grouped dimension
 * in each query.
 */
export function createMetricsRuntime(measures: readonly FixtureMeasure[]): PageRuntime {
  return createMockFrameRuntime({
    view: metricsView(measures),
    compileViewQuery: compileWithWindow,
    engine: {
      query: async (query, options) => {
        const { sql, parameters } = toFragmentObject(query);
        return sql.includes('JSONExtract')
          ? selectedMeasures(options, parameters)
          : metricsTable(sql);
      },
    },
  });
}
