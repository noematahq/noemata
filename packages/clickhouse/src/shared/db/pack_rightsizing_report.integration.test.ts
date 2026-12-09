import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { frameDocumentKind } from '@noemata/frames/shared/document/frame_document_kind.ts';
import { FrameViews } from '@noemata/frames/shared/testing/frame_views.ts';
import { UNSCOPED } from '@noemata/frames/shared/view/model/view_scope.ts';
import { lowerAuthoredExpression } from '@noemata/frames/shared/testing/lower_authored_expression.ts';
import type { ExprQuery } from '@noemata/frames-schema/blocks/nodes/expressions/query/query_schema.ts';
import { renderCompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { unroutedInstance } from '@noemata/frames/shared/testing/compile_view.ts';
import { MergedDocument } from '@noemata/frames/shared/document/merged_document.ts';
import { createTestClient } from '../testing/test_client.ts';
import { CLICKHOUSE_COMPILER } from '../testing/clickhouse_compiler_driver.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';
import { clickhouseViewDialect } from './query_compiler/lower_measures.ts';

const root = new URL('../../../../../packages/integrations/opentelemetry/frames/', import.meta.url);
const integrationsRoot = new URL('../../../../../packages/integrations/', import.meta.url);
const table = `rightsizing_metrics_${crypto.randomUUID().replaceAll('-', '')}`;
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

const cases = ['clusters', 'replacement', 'named', 'coverage'] as const;
it.for(cases)('computes %s rightsizing through the shipped report view', async (mode) => {
  const end = Date.UTC(2026, cases.indexOf(mode), 15);
  const rows: Array<Record<string, unknown>> = [];
  const metric = (
    cluster: string,
    pod: string,
    uid: string,
    name: string,
    value: number,
    offset = -600_000,
    container = 'app',
    service = '',
  ) => {
    rows.push({
      TimeUnix: new Date(end + offset).toISOString().replace('T', ' ').slice(0, -1),
      ServiceName: service,
      MetricName: name,
      Value: value,
      ResourceAttributes: {
        'k8s.cluster.name': cluster,
        'k8s.namespace.name': 'shared',
        'k8s.pod.name': pod,
        'k8s.pod.uid': uid,
        'k8s.container.name': container,
      },
      Attributes: {},
    });
  };
  const usage = (
    cluster: string,
    uid: string,
    cpu: number,
    memory: number,
    offset = -600_000,
    service = '',
  ) => {
    metric(cluster, 'same-name', uid, 'container.cpu.usage', cpu, offset, 'app', service);
    metric(
      cluster,
      'same-name',
      uid,
      'container.memory.working_set',
      memory,
      offset,
      'app',
      service,
    );
  };
  const request = (
    cluster: string,
    uid: string,
    cpu: number,
    memory: number,
    offset = -600_000,
    service = '',
  ) => {
    metric(cluster, 'same-name', uid, 'k8s.container.cpu_request', cpu, offset, 'app', service);
    metric(
      cluster,
      'same-name',
      uid,
      'k8s.container.memory_request',
      memory,
      offset,
      'app',
      service,
    );
  };
  const node = (cluster: string, name: string, type: string, region: string, offset = -600_000) => {
    rows.push({
      TimeUnix: new Date(end + offset).toISOString().replace('T', ' ').slice(0, -1),
      ServiceName: '',
      MetricName: 'k8s.node.allocatable_cpu',
      Value: 4,
      ResourceAttributes: {
        'k8s.cluster.name': cluster,
        'k8s.node.name': name,
        'host.type': type,
        'cloud.region': region,
        'cloud.provider': 'gcp',
      },
      Attributes: {},
    });
  };
  /** Expected dominant instance family, region, and provider; clusters without node rows have none. */
  const placement: Record<string, { Family: string; Region: string; Provider: string }> = {};
  const expected: Array<Record<string, unknown>> = [];
  const expectPod = (cluster: string, resource: string, requested: number, used: number) => {
    expected.push({
      Cluster: cluster,
      Ns: 'shared',
      Resource: resource,
      RequestedTotal: requested,
      UsedTotal: used,
      Reclaimable: Math.max(requested - used, 0),
      PodCount: 1,
      ContainerCount: 1,
      Family: placement[cluster]?.Family ?? null,
      Region: placement[cluster]?.Region ?? null,
      Provider: placement[cluster]?.Provider ?? null,
    });
  };
  if (mode === 'clusters') {
    // Two e2 nodes outnumber one n2 node; nodes last seen two hours earlier are excluded.
    node('left', 'a', 'e2-standard-4', 'europe-west4');
    node('left', 'b', 'e2-standard-4', 'europe-west4');
    node('left', 'c', 'n2-standard-8', 'us-central1');
    node('left', 'd', 'n2-standard-8', 'us-central1', -7_200_000);
    node('left', 'e', 'n2-standard-8', 'us-central1', -7_200_000);
    placement.left = { Family: 'e2-standard', Region: 'europe-west4', Provider: 'gcp' };
    usage('left', '', 1, 100);
    request('left', '', 4, 400);
    usage('right', '', 8, 800, -500_000);
    request('right', '', 12, 1200, -500_000);
    expectPod('left', 'CPU cores', 4, 1);
    expectPod('left', 'memory bytes', 400, 100);
    expectPod('right', 'CPU cores', 12, 8);
    expectPod('right', 'memory bytes', 1200, 800);
  } else if (mode === 'replacement') {
    usage('one', 'old-uid', 100, 10000, -86_400_000);
    request('one', 'old-uid', 120, 12000, -86_400_000);
    usage('one', 'new-uid', 1, 100);
    request('one', 'new-uid', 4, 400);
    expectPod('one', 'CPU cores', 4, 1);
    expectPod('one', 'memory bytes', 400, 100);
  } else if (mode === 'named') {
    usage('one', 'uid', 1, 100, -600_000, 'kubelet-collector');
    request('one', 'uid', 4, 400, -600_000, 'cluster-collector');
    expectPod('one', 'CPU cores', 4, 1);
    expectPod('one', 'memory bytes', 400, 100);
  } else {
    usage('', '', 8, 100);
    request('', '', 4, 400);
    // A sidecar with a request but no usage sample has no coverage and is left out.
    metric('', 'same-name', '', 'k8s.container.memory_request', 200, -600_000, 'sidecar');
    metric('', 'usage-only', 'no-request', 'container.cpu.usage', 1);
    metric('', 'request-only', 'no-usage', 'k8s.container.cpu_request', 4);
    metric('', 'stale', 'stale-request', 'container.cpu.usage', 1);
    metric('', 'stale', 'stale-request', 'k8s.container.cpu_request', 4, -7_200_000);
    expectPod('', 'CPU cores', 4, 8);
    expectPod('', 'memory bytes', 400, 100);
  }
  await client.insert({
    table,
    values: rows,
    format: 'JSONEachRow',
    abort_signal: lifetime.signal,
  });
  const source = await client.query({
    query: `SELECT max(toUnixTimestamp64Milli(TimeUnix)) AS At FROM ${table} WHERE TimeUnix >= fromUnixTimestamp64Milli(${end - 7 * 86_400_000}) AND TimeUnix < fromUnixTimestamp64Milli(${end})`,
    format: 'JSONEachRow',
    abort_signal: lifetime.signal,
  });
  expect((await source.json<{ At: number }>()).map((row) => Number(row.At))).toEqual([
    end + (mode === 'clusters' ? -500_000 : -600_000),
  ]);
  const load = (ref: string) => {
    const id = ref.replace(/^@frames\//, '');
    // The OpenTelemetry views import the core detection views, which read other packs' views.
    const [, pack, rest] = /^@([^/]+)\/(.+)$/.exec(id) ?? [];
    const file = new URL(
      `${pack === 'core' ? 'core/@core' : `${pack}/frames`}/${rest}.frame.json`,
      integrationsRoot,
    );
    return MergedDocument.fromText(
      frameDocumentKind,
      readFileSync(file, 'utf8').replaceAll('otel_metrics_gauge', table),
      { path: `@frames/${id}.frame.json`, cached: testInterning.cached },
    );
  };
  const view = await new FrameViews(async (ref) => load(ref), clickhouseViewDialect).view(
    load('@opentelemetry/k8s/reports'),
  );
  const reports = JSON.parse(readFileSync(new URL('k8s/reports.workflows.json', root), 'utf8')) as {
    workflows: {
      weekly_rightsizing_report: { execute: { steps: [ExprQuery, unknown, unknown] } };
    };
  };
  const query = reports.workflows.weekly_rightsizing_report.execute.steps[0];
  const lowered = lowerAuthoredExpression(
    query,
    { timerange: { start: end - 86_400_000, end }, timezone: 'UTC', roundTimerange: false },
    clickhouseDialect,
  );
  const compiled = renderCompiledQuery(
    CLICKHOUSE_COMPILER.compile(
      unroutedInstance(view.parameterize(UNSCOPED)),
      lowered.node,
      lowered.context,
    ),
    clickhouseDialect,
  );
  const response = await client.query({
    query: compiled.sql,
    query_params: compiled.parameters,
    format: 'JSONEachRow',
    abort_signal: lifetime.signal,
  });
  const result = await response.json<Record<string, unknown>>();
  const sort = (items: Array<Record<string, unknown>>) =>
    items.sort((a, b) =>
      JSON.stringify([a.Cluster, a.Resource]).localeCompare(
        JSON.stringify([b.Cluster, b.Resource]),
      ),
    );
  expect(
    sort(
      result.map((row) => ({
        ...row,
        PodCount: Number(row.PodCount),
        ContainerCount: Number(row.ContainerCount),
      })),
    ),
  ).toEqual(sort(expected));

  const recommendations = JSON.parse(
    readFileSync(new URL('k8s/detectors.workflows.json', root), 'utf8'),
  ) as {
    workflows: Record<string, { execute: { threshold: { from: ExprQuery } } }>;
  };
  const round = (value: unknown) => Math.round(Number(value) * 1e6) / 1e6;
  const pooled = (used: unknown, level: number) => round(Number(used) * (1 + level * 99));
  await Promise.all(
    (
      [
        ['pod_cpu_request_oversized', 'CPU cores'],
        ['pod_memory_request_oversized', 'memory bytes'],
        ['pod_memory_request_undersized', 'memory bytes'],
      ] as const
    ).map(async ([name, resource]) => {
      const input = recommendations.workflows[name]!.execute.threshold.from;
      const loweredRecommendation = lowerAuthoredExpression(
        input,
        { timerange: { start: end - 86_400_000, end }, timezone: 'UTC', roundTimerange: false },
        clickhouseDialect,
      );
      const compiledRecommendation = renderCompiledQuery(
        CLICKHOUSE_COMPILER.compile(
          unroutedInstance(view.parameterize(UNSCOPED)),
          loweredRecommendation.node,
          loweredRecommendation.context,
        ),
        clickhouseDialect,
      );
      const response = await client.query({
        query: compiledRecommendation.sql,
        query_params: compiledRecommendation.parameters,
        format: 'JSONEachRow',
        abort_signal: lifetime.signal,
      });
      const rows: Array<Record<string, unknown>> = (
        await response.json<Record<string, unknown>>()
      ).map((row) => ({
        ...row,
        Usage: round(row.Usage),
        ...('TargetUsage' in row ? { TargetUsage: round(row.TargetUsage) } : {}),
      }));
      expect(
        rows.sort((a, b) => String(a.K8sClusterName).localeCompare(String(b.K8sClusterName))),
        name,
      ).toEqual(
        expected
          .filter((row) => row.Resource === resource)
          .map((row) => ({
            K8sClusterName: row.Cluster,
            K8sNamespaceName: row.Ns,
            K8sWorkloadName: 'same-name',
            K8sContainerName: 'app',
            // The workload key pools usage across pod replacements (p95 and p90 of the
            // old and new pod samples); the request is the latest one within the hour.
            Usage: mode === 'replacement' ? pooled(row.UsedTotal, 0.95) : row.UsedTotal,
            Request: row.RequestedTotal,
            ...(resource === 'CPU cores'
              ? { TargetUsage: mode === 'replacement' ? pooled(row.UsedTotal, 0.9) : row.UsedTotal }
              : {}),
          }))
          .sort((a, b) => String(a.K8sClusterName).localeCompare(String(b.K8sClusterName))),
      );
    }),
  );
});
