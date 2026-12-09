import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { frameDocumentKind } from '@noemata/frames/shared/document/frame_document_kind.ts';
import { FrameViews } from '@noemata/frames/shared/testing/frame_views.ts';
import { UNSCOPED } from '@noemata/frames/shared/view/model/view_scope.ts';
import { lowerAuthoredExpression } from '@noemata/frames/shared/testing/lower_authored_expression.ts';
import { renderCompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { unroutedInstance } from '@noemata/frames/shared/testing/compile_view.ts';
import { MergedDocument } from '@noemata/frames/shared/document/merged_document.ts';
import { createTestClient } from '../testing/test_client.ts';
import { CLICKHOUSE_COMPILER } from '../testing/clickhouse_compiler_driver.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';
import { clickhouseViewDialect } from './query_compiler/lower_measures.ts';

const root = new URL('../../../../../packages/integrations/opentelemetry/frames/', import.meta.url);
const table = `missing_resources_${crypto.randomUUID().replaceAll('-', '')}`;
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

it.for([
  ['', 0],
  ['', 1],
  ['named-collector', 0],
  ['named-collector', 1],
] as const)(
  'detects missing resources for collector/join settings %s',
  async ([service, joinUseNulls]) => {
    const day = (service === '' ? 1 : 3) + joinUseNulls;
    const containers = [
      { pod: 'none', namespace: 'app', metrics: ['ready'] },
      { pod: 'cpu', namespace: 'app', metrics: ['ready', 'cpu_request'] },
      { pod: 'memory', namespace: 'app', metrics: ['ready', 'memory_request'] },
      { pod: 'limit', namespace: 'app', metrics: ['ready', 'memory_limit'] },
      {
        pod: 'all',
        namespace: 'app',
        metrics: ['ready', 'cpu_request', 'memory_request', 'memory_limit'],
      },
      { pod: 'unobserved', namespace: 'app', metrics: ['memory_limit'] },
      { pod: 'none', namespace: 'other', metrics: ['ready', 'memory_limit', 'cpu_request'] },
      { pod: 'system', namespace: 'kube-system', metrics: ['ready'] },
      { pod: 'system', namespace: 'kube-public', metrics: ['ready'] },
    ];
    await client.insert({
      table,
      format: 'JSONEachRow',
      abort_signal: lifetime.signal,
      values: containers.flatMap((container) =>
        container.metrics.map((metric) => ({
          TimeUnix: `2026-01-0${day} 00:00:01.000`,
          ServiceName: service,
          MetricName: `k8s.container.${metric}`,
          Value: 1,
          ResourceAttributes: {
            'k8s.namespace.name': container.namespace,
            'k8s.pod.name': container.pod,
            'k8s.container.name': 'main',
          },
          Attributes: {},
        })),
      ),
    });
    const document = MergedDocument.fromText(
      frameDocumentKind,
      readFileSync(new URL('views/metrics_gauge.frame.json', root), 'utf8').replaceAll(
        'otel_metrics_gauge',
        table,
      ),
      {
        path: '@frames/@opentelemetry/views/metrics_gauge.frame.json',
        cached: testInterning.cached,
      },
    );
    const view = await new FrameViews(async (ref) => {
      throw new Error(`Unexpected import: ${ref}`);
    }, clickhouseViewDialect).view(document);
    const detectors = JSON.parse(
      readFileSync(new URL('k8s/detectors.workflows.json', root), 'utf8'),
    ) as {
      workflows: Record<
        string,
        { execute: { threshold: { from: { '@expr/query': { sql: string } } } } }
      >;
    };
    const actual = await Promise.all(
      ['container_no_memory_limit', 'container_no_requests'].map(async (name) => {
        const lowered = lowerAuthoredExpression(
          detectors.workflows[name]!.execute.threshold.from,
          {
            timerange: { start: Date.UTC(2026, 0, day), end: Date.UTC(2026, 0, day + 1) },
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
          query: `${query.sql} SETTINGS join_use_nulls = ${joinUseNulls}`,
          query_params: query.parameters,
          format: 'JSONEachRow',
          abort_signal: lifetime.signal,
        });
        const rows = await response.json<{
          K8sNamespaceName: string;
          K8sWorkloadName: string;
          K8sContainerName: string;
          Missing: number;
        }>();
        return [
          name,
          Object.fromEntries(
            rows
              .map((row) => [
                `${row.K8sNamespaceName}/${row.K8sWorkloadName}/${row.K8sContainerName}`,
                row.Missing,
              ])
              .sort(),
          ),
        ];
      }),
    );
    expect(Object.fromEntries(actual)).toEqual({
      container_no_memory_limit: {
        'app/all/main': 0,
        'app/cpu/main': 1,
        'app/limit/main': 0,
        'app/memory/main': 1,
        'app/none/main': 1,
        'other/none/main': 0,
      },
      container_no_requests: {
        'app/all/main': 0,
        'app/cpu/main': 0,
        'app/limit/main': 1,
        'app/memory/main': 0,
        'app/none/main': 1,
        'other/none/main': 0,
      },
    });
  },
);
