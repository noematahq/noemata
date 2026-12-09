import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { frameDocumentKind } from '@noemata/frames/shared/document/frame_document_kind.ts';
import { FrameViews } from '@noemata/frames/shared/testing/frame_views.ts';
import { UNSCOPED } from '@noemata/frames/shared/view/model/view_scope.ts';
import { lowerAuthoredExpression } from '@noemata/frames/shared/testing/lower_authored_expression.ts';
import type { WorkflowExecute } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { renderCompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { unroutedInstance } from '@noemata/frames/shared/testing/compile_view.ts';
import { MergedDocument } from '@noemata/frames/shared/document/merged_document.ts';
import { documentFromDefinition } from '@noemata/frames/shared/testing/document_from_definition.ts';
import { createTestClient } from '../testing/test_client.ts';
import { CLICKHOUSE_COMPILER } from '../testing/clickhouse_compiler_driver.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';
import { clickhouseViewDialect } from './query_compiler/lower_measures.ts';

const root = new URL('../../../../../packages/integrations/opentelemetry/frames/', import.meta.url);
const table = `kubernetes_collectors_${crypto.randomUUID().replaceAll('-', '')}`;
const lifetime = new AbortController();
let client: ClickHouseClientLike;
beforeAll(async () => {
  client = createTestClient();
  await client.command({
    query: `CREATE TABLE ${table} (TimeUnix DateTime64(3, 'UTC'), ServiceName String, MetricName String, Value Float64, ResourceAttributes Map(String, String), Attributes Map(String, String)) ENGINE = Memory`,
    abort_signal: lifetime.signal,
  });
  await client.command({
    query: `CREATE TABLE ${table}_events (Timestamp DateTime64(3, 'UTC'), ServiceName String, K8sClusterName String, K8sNamespaceName String, K8sPodName String, IsEntrySpan UInt8, ObjectNamespace String, ObjectName String, ObjectUid String, ObjectKind String, EventReason String) ENGINE = Memory`,
    abort_signal: lifetime.signal,
  });
});
afterAll(async () => {
  lifetime.abort();
  await client.command({ query: `DROP TABLE ${table}` });
  await client.command({ query: `DROP TABLE ${table}_events` });
  await client.close();
});

it('keeps Kubernetes source coverage when the collector has a service name', async () => {
  const metrics = [
    'k8s.node.filesystem.usage',
    'k8s.node.filesystem.capacity',
    'k8s.pod.memory.working_set',
    'k8s.pod.cpu.usage',
    'k8s.volume.available',
    'k8s.volume.capacity',
    'k8s.node.condition_ready',
    'k8s.namespace.phase',
    'k8s.container.ready',
    'k8s.hpa.min_replicas',
    'k8s.hpa.max_replicas',
    'k8s.hpa.current_replicas',
    'k8s.job.failed_pods',
    'k8s.node.cpu.usage',
    'k8s.node.memory.working_set',
    'k8s.node.allocatable_cpu',
    'k8s.node.allocatable_memory',
    'k8s.deployment.desired',
  ];
  await client.insert({
    table,
    format: 'JSONEachRow',
    abort_signal: lifetime.signal,
    values: [1, 15].flatMap((day) =>
      metrics.flatMap((metric) =>
        [0, 1, 2].map((hour) => ({
          TimeUnix: `2026-01-${String(day).padStart(2, '0')} 0${hour}:00:01.000`,
          ServiceName: day === 1 ? '' : 'named-collector',
          MetricName: metric,
          Value: hour + 1,
          ResourceAttributes: {
            'k8s.cluster.name': 'cluster',
            'k8s.namespace.name': 'app',
            'k8s.node.name': 'node',
            'k8s.pod.name': 'pod',
            'k8s.deployment.name': 'deployment',
            'k8s.container.name': 'container',
            'k8s.volume.name': 'volume',
            'k8s.volume.type': 'persistentVolumeClaim',
            'k8s.hpa.name': 'hpa',
            'k8s.job.name': 'job',
            'container.image.name': 'image',
            'container.image.tag': 'latest',
          },
          Attributes: {},
        })),
      ),
    ),
  });
  const metricsDocument = MergedDocument.fromText(
    frameDocumentKind,
    readFileSync(new URL('views/metrics_gauge.frame.json', root), 'utf8').replaceAll(
      'otel_metrics_gauge',
      table,
    ),
    { path: '@frames/@opentelemetry/views/metrics_gauge.frame.json', cached: testInterning.cached },
  );
  const document = documentFromDefinition(
    frameDocumentKind,
    {
      view: {
        imports: {
          '@opentelemetry/views/metrics_gauge': {
            tables: [
              'metrics_gauge',
              'k8s_pod_usage',
              'k8s_container_usage',
              'k8s_node_usage',
              'k8s_node_status',
              'k8s_pod_phase',
              'k8s_container_status',
              'k8s_workloads',
              'k8s_service_endpoints',
              'kafka_broker_gauges',
              'kafka_consumer',
              'k8s_hpa',
              'k8s_volumes',
              'k8s_resource_quota',
              'k8s_jobs',
              'k8s_cronjobs',
              'k8s_namespaces',
              'k8s_pod_status',
            ],
          },
        },
        tables: {
          traces: { table: { from: `${table}_events`, timestamp: 'Timestamp' } },
          k8s_events: { table: { from: `${table}_events`, timestamp: 'Timestamp' } },
        },
      },
    },
    { path: '@frames/collector-coverage.frame.json' },
  );
  const view = await new FrameViews(async () => metricsDocument, clickhouseViewDialect).view(
    document,
  );
  const detectors = JSON.parse(
    readFileSync(new URL('k8s/detectors.workflows.json', root), 'utf8'),
  ) as {
    workflows: Record<string, { execute: WorkflowExecute } | { use: { ref: string } }>;
  };
  const templates = JSON.parse(
    readFileSync(new URL('k8s/workflows.templates.json', root), 'utf8'),
  ) as {
    templates: {
      workflows: Record<string, { partial: { template: { execute: WorkflowExecute } } }>;
    };
  };
  const names = [
    'node_disk_forecast',
    'pod_outlier_in_workload',
    'pvc_forecast',
    'node_left',
    'new_namespace',
    'image_changed',
    'hpa_bounds_changed',
    'job_failed',
    'image_tag_latest',
    'idle_workload',
    'node_underutilized',
    'pvc_oversized',
    'hpa_thrashing',
    'single_replica_deployment',
  ];
  const actual = await Promise.all(
    names.map(async (name) => {
      const workflow = detectors.workflows[name]!;
      const execute =
        'execute' in workflow
          ? workflow.execute
          : templates.templates.workflows[name]!.partial.template.execute;
      const detection =
        'threshold' in execute
          ? execute.threshold
          : 'appears' in execute
            ? execute.appears
            : 'disappears' in execute
              ? execute.disappears
              : 'value_change' in execute
                ? execute.value_change
                : 'changes' in execute
                  ? execute.changes
                  : null;
      if (!detection) {
        throw new Error(`Unexpected detection variant: ${name}`);
      }
      if (typeof detection.from === 'object' && '@expr/use' in detection.from) {
        throw new Error(`Unexpected source template: ${name}`);
      }
      const from = detection.from;
      const rows = await Promise.all(
        [1, 15].map(async (day) => {
          const source =
            typeof from === 'object' && '@expr/query' in from
              ? from
              : typeof from === 'object'
                ? { '@expr/query': from }
                : { '@expr/query': { from, where: detection.where } };
          const lowered = lowerAuthoredExpression(
            source,
            {
              timerange: { start: Date.UTC(2026, 0, day), end: Date.UTC(2026, 0, day, 3) },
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
            query: `SELECT count() AS Rows FROM (${query.sql})`,
            query_params: query.parameters,
            format: 'JSONEachRow',
            abort_signal: lifetime.signal,
          });
          return (await response.json<{ Rows: number }>())[0]!.Rows;
        }),
      );
      return [name, { unnamed: rows[0], named: rows[1] }] as const;
    }),
  );
  const result = Object.fromEntries(actual);
  expect(result).toEqual(
    Object.fromEntries(
      actual.map(([name, counts]) => [name, { unnamed: counts.unnamed, named: counts.unnamed }]),
    ),
  );
  expect(Object.fromEntries(actual.map(([name, counts]) => [name, counts.unnamed > 0]))).toEqual(
    Object.fromEntries(names.map((name) => [name, true])),
  );
});
