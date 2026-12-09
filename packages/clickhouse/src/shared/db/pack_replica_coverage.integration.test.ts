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
const table = `replica_coverage_${crypto.randomUUID().replaceAll('-', '')}`;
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

it.for(['', 'named-collector'])(
  'requires both replica readings for collector %s',
  async (service) => {
    const day = service === '' ? 1 : 2;
    const kinds = [
      {
        name: 'daemonset_missing_pods',
        kind: 'daemonset',
        desired: 'desired_scheduled_nodes',
        ready: 'ready_nodes',
        column: 'K8sDaemonSetName',
      },
      {
        name: 'statefulset_mismatch',
        kind: 'statefulset',
        desired: 'desired_pods',
        ready: 'ready_pods',
        column: 'K8sStatefulSetName',
      },
    ];
    const scenarios = [
      { name: 'healthy', desired: 3, ready: 3 },
      { name: 'short', desired: 3, ready: 1 },
      { name: 'zero-ready', desired: 3, ready: 0 },
      { name: 'scaled-zero', desired: 0, ready: 0 },
      { name: 'missing-ready', desired: 3, ready: null },
      { name: 'missing-desired', desired: null, ready: 1 },
    ];
    await client.insert({
      table,
      format: 'JSONEachRow',
      abort_signal: lifetime.signal,
      values: kinds.flatMap((kind) =>
        scenarios.flatMap((scenario) =>
          (['desired', 'ready'] as const).flatMap((reading) =>
            scenario[reading] === null
              ? []
              : [
                  {
                    TimeUnix: `2026-01-0${day} 00:00:01.000`,
                    ServiceName: service,
                    MetricName: `k8s.${kind.kind}.${kind[reading]}`,
                    Value: scenario[reading],
                    ResourceAttributes: {
                      'k8s.namespace.name': 'app',
                      [`k8s.${kind.kind}.name`]: scenario.name,
                    },
                    Attributes: {},
                  },
                ],
          ),
        ),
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
      workflows: Record<string, { execute: { threshold: { from: ExprQuery } } }>;
    };
    const actual = await Promise.all(
      kinds.map(async (kind) => {
        const lowered = lowerAuthoredExpression(
          detectors.workflows[kind.name]!.execute.threshold.from,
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
          query: query.sql,
          query_params: query.parameters,
          format: 'JSONEachRow',
          abort_signal: lifetime.signal,
        });
        const rows = await response.json<
          { K8sNamespaceName: string; Desired: number; Ready: number } & Record<
            string,
            string | number
          >
        >();
        return [
          kind.name,
          Object.fromEntries(
            rows
              .map((row) => [
                `${row.K8sNamespaceName}/${row[kind.column]}`,
                { desired: row.Desired, ready: row.Ready },
              ])
              .sort(),
          ),
        ];
      }),
    );
    const expected = {
      'app/healthy': { desired: 3, ready: 3 },
      'app/scaled-zero': { desired: 0, ready: 0 },
      'app/short': { desired: 3, ready: 1 },
      'app/zero-ready': { desired: 3, ready: 0 },
    };
    expect(Object.fromEntries(actual)).toEqual({
      daemonset_missing_pods: expected,
      statefulset_mismatch: expected,
    });
  },
);
