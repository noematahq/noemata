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

const root = new URL('../../../../../packages/integrations/', import.meta.url);
const table = `receiver_metrics_${crypto.randomUUID().replaceAll('-', '')}`;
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

it.for(['missing', 'ready_only', 'present', 'absent'] as const)(
  'evaluates %s Kubernetes metrics through the shipped collector view',
  async (mode) => {
    const day = { missing: 1, present: 2, absent: 3, ready_only: 4 }[mode];
    const siblings = [
      'k8s.node.allocatable_cpu',
      'k8s.job.active_pods',
      'k8s.daemonset.current_scheduled_nodes',
    ];
    const pressure = [
      'k8s.node.condition_memory_pressure',
      'k8s.node.condition_disk_pressure',
      'k8s.node.condition_pid_pressure',
    ];
    const expected = ['k8s.job.failed_pods', 'k8s.daemonset.desired_scheduled_nodes'];
    // `ready_only` is the cluster receiver's default `node_conditions_to_report`.
    const metrics = {
      absent: ['otelcol_process_memory_rss'],
      present: [...siblings, ...pressure, ...expected],
      ready_only: [...siblings, 'k8s.node.condition_ready', ...expected],
      missing: siblings,
    }[mode];
    await client.insert({
      table,
      format: 'JSONEachRow',
      abort_signal: lifetime.signal,
      values: metrics.map((metric, index) => ({
        TimeUnix: `2026-01-0${day} 00:00:01.000`,
        ServiceName: index % 2 ? 'kubernetes-collector' : '',
        MetricName: metric,
        Value: 0,
        ResourceAttributes: {},
        Attributes: {},
      })),
    });
    const load = (ref: string) => {
      const [pack, ...path] = ref
        .replace(/^@frames\//, '')
        .replace(/^@/, '')
        .split('/');
      return MergedDocument.fromText(
        frameDocumentKind,
        readFileSync(
          new URL(`${pack}/frames/${path.join('/')}.frame.json`, root),
          'utf8',
        ).replaceAll('otel_metrics_gauge', table),
        { path: `@frames/@${pack}/${path.join('/')}.frame.json`, cached: testInterning.cached },
      );
    };
    const view = await new FrameViews(async (ref) => load(ref), clickhouseViewDialect).view(
      load('@otel_collector/views/collector'),
    );
    const detectors = JSON.parse(
      readFileSync(new URL('otel_collector/frames/detectors.workflows.json', root), 'utf8'),
    ) as {
      workflows: {
        receiver_metric_disabled: {
          execute: { threshold: { from: { '@expr/query': { sql: string } } } };
        };
      };
    };
    const rule = detectors.workflows.receiver_metric_disabled.execute.threshold;
    const lowered = lowerAuthoredExpression(
      rule.from,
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
    const rows = await response.json<{ Family: string; Missing: number }>();
    expect(Object.fromEntries(rows.map((row) => [row.Family, row.Missing]))).toEqual({
      'k8s.node.condition': mode === 'missing' || mode === 'ready_only' ? 1 : 0,
      'k8s.job': mode === 'missing' ? 1 : 0,
      'k8s.daemonset': mode === 'missing' ? 1 : 0,
    });
  },
);
