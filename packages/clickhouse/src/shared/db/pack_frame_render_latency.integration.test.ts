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
const table = `frame_render_${crypto.randomUUID().replaceAll('-', '')}`;
const lifetime = new AbortController();
let client: ClickHouseClientLike;
beforeAll(async () => {
  client = createTestClient();
  await client.command({
    query: `CREATE TABLE ${table} (Timestamp DateTime64(3, 'UTC'), ServiceName String, SpanName String, Duration UInt64, ResourceAttributes Map(String, String), SpanAttributes Map(String, String)) ENGINE = Memory`,
    abort_signal: lifetime.signal,
  });
});
afterAll(async () => {
  lifetime.abort();
  await client.command({ query: `DROP TABLE ${table}` });
  await client.close();
});

it('evaluates the sample guard and p95 separately for each attributed frame', async () => {
  const cases = [
    { frame: '', samples: 30, duration: 9000 },
    { frame: 'fast', samples: 1000, duration: 10 },
    { frame: 'slow', samples: 20, duration: 3000 },
    { frame: 'sparse', samples: 19, duration: 9000 },
    { frame: 'unrelated', samples: 30, duration: 9000 },
  ];
  await client.insert({
    table,
    format: 'JSONEachRow',
    abort_signal: lifetime.signal,
    values: cases.flatMap((c) =>
      Array.from({ length: c.samples }, () => ({
        Timestamp: '2026-01-01 00:00:01.000',
        ServiceName: 'noemata-client',
        SpanName: c.frame === 'unrelated' ? 'frame.query_view' : 'frame.render',
        Duration: c.duration * 1e6,
        ResourceAttributes: {
          'service.namespace': 'noemata',
          'deployment.environment.name': 'production',
        },
        SpanAttributes: c.frame ? { 'noemata.frame_id': c.frame } : {},
      })),
    ),
  });
  const document = MergedDocument.fromText(
    frameDocumentKind,
    readFileSync(new URL('noemata/frames/views/spans.frame.json', root), 'utf8'),
    { path: '@frames/@noemata/views/spans.frame.json', cached: testInterning.cached },
  );
  const view = await new FrameViews(
    async () =>
      MergedDocument.fromText(
        frameDocumentKind,
        readFileSync(
          new URL('opentelemetry/frames/views/traces.frame.json', root),
          'utf8',
        ).replaceAll('otel_traces', table),
        { path: '@frames/@opentelemetry/views/traces.frame.json', cached: testInterning.cached },
      ),
    clickhouseViewDialect,
  ).view(document);
  const templates = JSON.parse(
    readFileSync(new URL('noemata/frames/workflows.templates.json', root), 'utf8'),
  ) as {
    templates: {
      workflows: {
        frame_render_latency: {
          partial: { template: { execute: { threshold: DetectionThreshold } } };
        };
      };
    };
  };
  const rule =
    templates.templates.workflows.frame_render_latency.partial.template.execute.threshold;
  const lowered = lowerAuthoredExpression(
    {
      '@expr/query': {
        from: 'traces',
        where: rule.where,
        group_by: rule.group_by,
        select: [
          'FrameId',
          { as: { Alerts: `toUInt8((${rule.require}) AND (${rule.value}) > 2000)` } },
        ],
        order_by: 'FrameId',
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
    { DeploymentEnvironment: 'production', FrameId: 'fast', Alerts: 0 },
    { DeploymentEnvironment: 'production', FrameId: 'slow', Alerts: 1 },
    { DeploymentEnvironment: 'production', FrameId: 'sparse', Alerts: 0 },
  ]);
});
