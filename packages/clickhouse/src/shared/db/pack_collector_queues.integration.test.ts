import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { frameDocumentKind } from '@noemata/frames/shared/document/frame_document_kind.ts';
import { FrameViews } from '@noemata/frames/shared/testing/frame_views.ts';
import { UNSCOPED } from '@noemata/frames/shared/view/model/view_scope.ts';
import { lowerAuthoredExpression } from '@noemata/frames/shared/testing/lower_authored_expression.ts';
import type { DetectionThreshold } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { renderCompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { unroutedInstance } from '@noemata/frames/shared/testing/compile_view.ts';
import { MergedDocument } from '@noemata/frames/shared/document/merged_document.ts';
import { createTestClient } from '../testing/test_client.ts';
import { CLICKHOUSE_COMPILER } from '../testing/clickhouse_compiler_driver.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';
import { clickhouseViewDialect } from './query_compiler/lower_measures.ts';

const root = new URL('../../../../../packages/integrations/', import.meta.url);
const table = `collector_queues_${crypto.randomUUID().replaceAll('-', '')}`;
const lifetime = new AbortController();
let client: ClickHouseClientLike;

beforeAll(async () => {
  client = createTestClient();
  await client.command({
    query: `CREATE TABLE ${table} (TimeUnix DateTime64(3, 'UTC'), ServiceName String, MetricName String, Value Float64, ResourceAttributes Map(String, String), Attributes Map(String, String)) ENGINE = Memory`,
    abort_signal: lifetime.signal,
  });
});

afterAll(async () => {
  lifetime.abort();
  await client.command({ query: `DROP TABLE ${table}` });
  await client.close();
});

it('does not let another collector or process hide an exporter queue under pressure', async () => {
  const queues = [
    { collector: 'small', process: 'one', size: 90, capacity: 100 },
    { collector: 'large', process: 'two', size: 5, capacity: 1000 },
    { collector: 'restarted', process: 'before', size: 90, capacity: 100 },
    { collector: 'restarted', process: 'after', size: 5, capacity: 1000 },
    { collector: 'healthy', process: 'three', size: 5, capacity: 100 },
  ];
  await client.insert({
    table,
    format: 'JSONEachRow',
    abort_signal: lifetime.signal,
    values: queues.flatMap((queue) =>
      Object.entries({ size: queue.size, capacity: queue.capacity }).map(([metric, value]) => ({
        TimeUnix: '2026-01-01 00:00:01.000',
        ServiceName: 'otelcol-contrib',
        MetricName: `otelcol_exporter_queue_${metric}`,
        Value: value,
        ResourceAttributes: {
          'host.name': 'host',
          'noemata.collector.instance': queue.collector,
          'service.instance.id': queue.process,
        },
        Attributes: { exporter: 'clickhouse', data_type: 'logs' },
      })),
    ),
  });
  const view = await collectorView();
  const detectors = JSON.parse(
    readFileSync(new URL('otel_collector/frames/detectors.workflows.json', root), 'utf8'),
  ) as {
    workflows: {
      collector_queue_pressure: { execute: { threshold: DetectionThreshold } };
    };
  };
  const rule = detectors.workflows.collector_queue_pressure.execute.threshold;
  const lowered = lowerAuthoredExpression(
    {
      '@expr/query': {
        from: 'metrics_gauge',
        where: rule.where,
        group_by: rule.group_by,
        select: [{ as: { Pressure: `toFloat64(${rule.value})` } }],
        order_by: 'tuple(CollectorInstance, ServiceInstanceId)',
      },
    },
    {
      timerange: { start: Date.UTC(2026, 0, 1), end: Date.UTC(2026, 0, 2) },
      timezone: 'UTC',
      roundTimerange: false,
    },
    clickhouseDialect,
  );
  const query = renderCompiledQuery(
    CLICKHOUSE_COMPILER.compile(
      unroutedInstance(view.parameterize(UNSCOPED)),
      lowered.node,
      lowered.context,
    ),
    clickhouseDialect,
  );
  const response = await client.query({
    query: query.sql,
    query_params: query.parameters,
    format: 'JSONEachRow',
    abort_signal: lifetime.signal,
  });
  expect(await response.json()).toEqual([
    {
      CollectorInstance: 'healthy',
      HostName: 'host',
      ServiceInstanceId: 'three',
      Exporter: 'clickhouse',
      ServiceName: 'otelcol-contrib',
      QueueSignal: 'logs',
      Pressure: 0.05,
    },
    {
      CollectorInstance: 'large',
      HostName: 'host',
      ServiceInstanceId: 'two',
      Exporter: 'clickhouse',
      ServiceName: 'otelcol-contrib',
      QueueSignal: 'logs',
      Pressure: 0.005,
    },
    {
      CollectorInstance: 'restarted',
      HostName: 'host',
      ServiceInstanceId: 'after',
      Exporter: 'clickhouse',
      ServiceName: 'otelcol-contrib',
      QueueSignal: 'logs',
      Pressure: 0.005,
    },
    {
      CollectorInstance: 'restarted',
      HostName: 'host',
      ServiceInstanceId: 'before',
      Exporter: 'clickhouse',
      ServiceName: 'otelcol-contrib',
      QueueSignal: 'logs',
      Pressure: 0.9,
    },
    {
      CollectorInstance: 'small',
      HostName: 'host',
      ServiceInstanceId: 'one',
      Exporter: 'clickhouse',
      ServiceName: 'otelcol-contrib',
      QueueSignal: 'logs',
      Pressure: 0.9,
    },
  ]);
});

async function collectorView() {
  return new FrameViews(
    async () =>
      MergedDocument.fromText(
        frameDocumentKind,
        readFileSync(
          new URL('opentelemetry/frames/views/metrics_gauge.frame.json', root),
          'utf8',
        ).replaceAll('otel_metrics_gauge', table),
        {
          path: '@frames/@opentelemetry/views/metrics_gauge.frame.json',
          cached: testInterning.cached,
        },
      ),
    clickhouseViewDialect,
  ).view(
    MergedDocument.fromText(
      frameDocumentKind,
      readFileSync(new URL('otel_collector/frames/views/metrics_gauge.frame.json', root), 'utf8'),
      {
        path: '@frames/@otel_collector/views/metrics_gauge.frame.json',
        cached: testInterning.cached,
      },
    ),
  );
}

it('counts pressured hours once across process changes without mixing capacities', async () => {
  const queues = [
    { collector: 'masked', process: 'small', hours: 6, size: 90, capacity: 100 },
    { collector: 'masked', process: 'large', hours: 6, size: 5, capacity: 1000 },
    { collector: 'duplicate', process: 'one', hours: 3, size: 90, capacity: 100 },
    { collector: 'duplicate', process: 'two', hours: 3, size: 90, capacity: 100 },
    { collector: 'boundary', process: 'one', hours: 6, size: 50, capacity: 100 },
    { collector: 'missing', process: 'one', hours: 6, size: 90, capacity: null },
    {
      collector: 'shared',
      host: 'left',
      process: 'one',
      hours: 3,
      offset: 0,
      size: 90,
      capacity: 100,
    },
    {
      collector: 'shared',
      host: 'right',
      process: 'one',
      hours: 3,
      offset: 3,
      size: 90,
      capacity: 100,
    },
  ];
  await client.insert({
    table,
    format: 'JSONEachRow',
    abort_signal: lifetime.signal,
    values: queues.flatMap((queue) =>
      Array.from({ length: queue.hours }, (_, hour) =>
        Object.entries({ size: queue.size, capacity: queue.capacity })
          .filter(([, value]) => value !== null)
          .map(([metric, value]) => ({
            TimeUnix: `2026-01-02 ${String(hour + (queue.offset ?? 0)).padStart(2, '0')}:00:01.000`,
            ServiceName: 'otelcol-contrib',
            MetricName: `otelcol_exporter_queue_${metric}`,
            Value: value,
            ResourceAttributes: {
              'host.name': queue.host ?? 'host',
              'noemata.collector.instance': queue.collector,
              'service.instance.id': queue.process,
            },
            Attributes: { exporter: 'clickhouse', data_type: 'logs' },
          })),
      ).flat(),
    ),
  });
  const detectors = JSON.parse(
    readFileSync(new URL('otel_collector/frames/detectors.workflows.json', root), 'utf8'),
  ) as {
    workflows: {
      queue_undersized: { execute: { threshold: { from: { '@expr/query': { sql: string } } } } };
    };
  };
  const rule = detectors.workflows.queue_undersized.execute.threshold;
  const lowered = lowerAuthoredExpression(
    {
      '@expr/query': {
        ...rule.from['@expr/query'],
      },
    },
    {
      timerange: { start: Date.UTC(2026, 0, 2), end: Date.UTC(2026, 0, 3) },
      timezone: 'UTC',
      roundTimerange: false,
    },
    clickhouseDialect,
  );
  const query = renderCompiledQuery(
    CLICKHOUSE_COMPILER.compile(
      unroutedInstance((await collectorView()).parameterize(UNSCOPED)),
      lowered.node,
      lowered.context,
    ),
    clickhouseDialect,
  );
  const response = await client.query({
    query: query.sql,
    query_params: query.parameters,
    format: 'JSONEachRow',
    abort_signal: lifetime.signal,
  });
  const rows = await response.json<{ HostName: string; CollectorInstance: string }>();
  expect(
    rows.sort(
      (a, b) =>
        a.HostName.localeCompare(b.HostName) ||
        a.CollectorInstance.localeCompare(b.CollectorInstance),
    ),
  ).toEqual([
    {
      CollectorInstance: 'boundary',
      HostName: 'host',
      Exporter: 'clickhouse',
      ServiceName: 'otelcol-contrib',
      QueueSignal: 'logs',
      PressuredHours: 0,
    },
    {
      CollectorInstance: 'duplicate',
      HostName: 'host',
      Exporter: 'clickhouse',
      ServiceName: 'otelcol-contrib',
      QueueSignal: 'logs',
      PressuredHours: 3,
    },
    {
      HostName: 'host',
      CollectorInstance: 'masked',
      Exporter: 'clickhouse',
      ServiceName: 'otelcol-contrib',
      QueueSignal: 'logs',
      PressuredHours: 6,
    },
    {
      CollectorInstance: 'missing',
      HostName: 'host',
      Exporter: 'clickhouse',
      ServiceName: 'otelcol-contrib',
      QueueSignal: 'logs',
      PressuredHours: 0,
    },
    {
      HostName: 'left',
      CollectorInstance: 'shared',
      Exporter: 'clickhouse',
      ServiceName: 'otelcol-contrib',
      QueueSignal: 'logs',
      PressuredHours: 3,
    },
    {
      HostName: 'right',
      CollectorInstance: 'shared',
      Exporter: 'clickhouse',
      ServiceName: 'otelcol-contrib',
      QueueSignal: 'logs',
      PressuredHours: 3,
    },
  ]);
});

it('identifies a collector by its configured name, else its Kubernetes namespace, kind and workload, else its service name', async () => {
  const daemonSet = (namespace: string, pod: string) => ({
    service: 'otelcol-contrib',
    resource: {
      'host.name': pod,
      'k8s.node.name': 'node',
      'k8s.namespace.name': namespace,
      'k8s.daemonset.name': 'otel-collector',
    },
  });
  const collectors: { service: string; resource: Record<string, string> }[] = [
    {
      service: 'otelcol-contrib',
      resource: { 'host.name': 'laptop', 'noemata.collector.instance': 'main' },
    },
    daemonSet('team-a', 'agent-a'),
    daemonSet('team-a', 'agent-b'),
    daemonSet('team-b', 'agent-c'),
    {
      service: 'otelcol-contrib',
      resource: {
        'host.name': 'gateway-a',
        'k8s.node.name': 'node',
        'k8s.namespace.name': 'team-a',
        'k8s.deployment.name': 'gateway',
      },
    },
    { service: 'otelcol', resource: { 'host.name': 'vm' } },
    { service: 'otelcol', resource: {} },
  ];
  await client.insert({
    table,
    format: 'JSONEachRow',
    abort_signal: lifetime.signal,
    values: collectors.map((collector) => ({
      TimeUnix: '2026-01-03 00:00:01.000',
      ServiceName: collector.service,
      MetricName: 'otelcol_process_memory_rss',
      Value: 1,
      ResourceAttributes: collector.resource,
      Attributes: {},
    })),
  });
  const view = await collectorView();
  const detectors = JSON.parse(
    readFileSync(new URL('otel_collector/frames/detectors.workflows.json', root), 'utf8'),
  ) as {
    workflows: {
      new_collector: { execute: { appears: { where: string; group_by: string[] } } };
    };
  };
  const rule = detectors.workflows.new_collector.execute.appears;
  const lowered = lowerAuthoredExpression(
    {
      '@expr/query': {
        from: 'metrics_gauge',
        where: rule.where,
        group_by: rule.group_by,
        select: [{ as: { Samples: 'toUInt32(count())' } }],
        order_by: 'tuple(HostName, CollectorInstance)',
      },
    },
    {
      timerange: { start: Date.UTC(2026, 0, 3), end: Date.UTC(2026, 0, 4) },
      timezone: 'UTC',
      roundTimerange: false,
    },
    clickhouseDialect,
  );
  const query = renderCompiledQuery(
    CLICKHOUSE_COMPILER.compile(
      unroutedInstance(view.parameterize(UNSCOPED)),
      lowered.node,
      lowered.context,
    ),
    clickhouseDialect,
  );
  const response = await client.query({
    query: query.sql,
    query_params: query.parameters,
    format: 'JSONEachRow',
    abort_signal: lifetime.signal,
  });
  expect(await response.json()).toEqual([
    { HostName: 'laptop', CollectorInstance: 'main', ServiceName: 'otelcol-contrib', Samples: 1 },
    {
      HostName: 'node',
      CollectorInstance: 'team-a/DaemonSet/otel-collector',
      ServiceName: 'otelcol-contrib',
      Samples: 2,
    },
    {
      HostName: 'node',
      CollectorInstance: 'team-a/Deployment/gateway',
      ServiceName: 'otelcol-contrib',
      Samples: 1,
    },
    {
      HostName: 'node',
      CollectorInstance: 'team-b/DaemonSet/otel-collector',
      ServiceName: 'otelcol-contrib',
      Samples: 1,
    },
    { HostName: 'vm', CollectorInstance: 'otelcol', ServiceName: 'otelcol', Samples: 1 },
  ]);
});
