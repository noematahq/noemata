import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { frameDocumentKind } from '@noemata/frames/shared/document/frame_document_kind.ts';
import { FrameViews } from '@noemata/frames/shared/testing/frame_views.ts';
import { UNSCOPED } from '@noemata/frames/shared/view/model/view_scope.ts';
import { lowerAuthoredExpression } from '@noemata/frames/shared/testing/lower_authored_expression.ts';
import type { AnyQueryExpression } from '@noemata/frames-schema/blocks/nodes/expressions/query/any_query_expression.ts';
import { renderCompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { ViewInstanceNode } from '@noemata/frames/shared/view/model/view_instance_node.ts';
import { unroutedInstance } from '@noemata/frames/shared/testing/compile_view.ts';
import { MergedDocument } from '@noemata/frames/shared/document/merged_document.ts';
import { createTestClient } from '../testing/test_client.ts';
import { CLICKHOUSE_COMPILER } from '../testing/clickhouse_compiler_driver.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';
import { clickhouseViewDialect } from './query_compiler/lower_measures.ts';

const root = new URL('../../../../../packages/integrations/', import.meta.url);
const dockerPack = new URL('../../../../../packages/integration-docker/frames/', import.meta.url);
const start = Date.UTC(2026, 0, 1);
const at = (seconds: number) =>
  new Date(start + seconds * 1000).toISOString().replace('T', ' ').replace('Z', '');
const lifetime = new AbortController();
const prefix = `docker_cpu_${crypto.randomUUID().replaceAll('-', '')}`;
const sum = `${prefix}_sum`;
const gauge = `${prefix}_gauge`;
let client: ClickHouseClientLike;
let instance: ViewInstanceNode;

beforeAll(async () => {
  client = createTestClient();
  await Promise.all(
    [sum, gauge].map((table) =>
      client.command({
        query: `CREATE TABLE ${table} (
    ServiceName String, ResourceAttributes Map(String, String), MetricName String,
    Attributes Map(String, String), TimeUnix DateTime64(9, 'UTC'),
    StartTimeUnix DateTime64(9, 'UTC'), Value Float64
  ) ENGINE = Memory`,
        abort_signal: lifetime.signal,
      }),
    ),
  );
  const document = MergedDocument.fromText(
    frameDocumentKind,
    readFileSync(new URL('views/containers.frame.json', dockerPack), 'utf8'),
    { path: '@frames/@docker/views/containers.frame.json', cached: testInterning.cached },
  );
  const view = await new FrameViews(async (ref) => {
    const name = ref.split('/').at(-1);
    if (name !== 'metrics_sum' && name !== 'metrics_gauge') {
      throw new Error(`Unexpected import: ${ref}`);
    }
    return MergedDocument.fromText(
      frameDocumentKind,
      readFileSync(new URL(`opentelemetry/frames/views/${name}.frame.json`, root), 'utf8')
        .replaceAll('otel_metrics_sum', sum)
        .replaceAll('otel_metrics_gauge', gauge),
      { path: `@frames/@opentelemetry/views/${name}.frame.json`, cached: testInterning.cached },
    );
  }, clickhouseViewDialect).view(document);
  instance = unroutedInstance(view.parameterize(UNSCOPED));
});

afterAll(async () => {
  lifetime.abort();
  await Promise.all([sum, gauge].map((table) => client.command({ query: `DROP TABLE ${table}` })));
  await client.close();
});

it('requires CPU observations before recommending a higher limit', async () => {
  const cases = [
    {
      name: 'busy',
      cpu: [
        [0, 0],
        [60, 60e9],
      ],
      limit: true,
      throttled: 50,
      expected: 0,
    },
    {
      name: 'duplicate-time',
      cpu: [
        [0, 0],
        [0, 5e9],
      ],
      limit: true,
      throttled: 50,
      expected: 0,
    },
    {
      name: 'idle',
      cpu: [
        [0, 0],
        [60, 0],
      ],
      limit: true,
      throttled: 50,
      expected: 1,
    },
    {
      name: 'low',
      cpu: [
        [0, 0],
        [60, 10e9],
      ],
      limit: true,
      throttled: 50,
      expected: 1,
    },
    { name: 'missing-cpu', cpu: [], limit: true, throttled: 50, expected: 0 },
    {
      name: 'missing-limit',
      cpu: [
        [0, 0],
        [60, 10e9],
      ],
      limit: false,
      throttled: 50,
      expected: 0,
    },
    { name: 'single-cpu', cpu: [[0, 10e9]], limit: true, throttled: 50, expected: 0 },
    {
      name: 'unthrottled',
      cpu: [
        [0, 0],
        [60, 10e9],
      ],
      limit: true,
      throttled: 10,
      expected: 0,
    },
  ] as const;
  const point = (name: string, metric: string, seconds: number, value: number) => ({
    ServiceName: 'docker',
    ResourceAttributes: { 'container.name': name, 'container.id': name },
    MetricName: metric,
    Attributes: {},
    TimeUnix: at(seconds),
    StartTimeUnix: at(-3600),
    Value: value,
  });
  await Promise.all([
    client.insert({
      table: sum,
      format: 'JSONEachRow',
      abort_signal: lifetime.signal,
      values: cases.flatMap(({ name, cpu, throttled }) => [
        ...[0, 60].map((seconds) =>
          point(name, 'container.cpu.throttling_data.periods', seconds, 100 + (seconds / 60) * 100),
        ),
        ...[0, 60].map((seconds) =>
          point(
            name,
            'container.cpu.throttling_data.throttled_periods',
            seconds,
            100 + (seconds / 60) * throttled,
          ),
        ),
        ...cpu.map(([seconds, value]) => point(name, 'container.cpu.usage.total', seconds, value)),
      ]),
    }),
    client.insert({
      table: gauge,
      format: 'JSONEachRow',
      abort_signal: lifetime.signal,
      values: cases
        .filter(({ limit }) => limit)
        .map(({ name }) => point(name, 'container.cpu.limit', 60, 1)),
    }),
  ]);
  const detectors = JSON.parse(
    readFileSync(new URL('detectors.workflows.json', dockerPack), 'utf8'),
  ) as {
    workflows: {
      container_cpu_limit_low: {
        execute: {
          threshold: {
            from: AnyQueryExpression;
            value: string;
            require: string;
          };
        };
      };
    };
  };
  const rule = detectors.workflows.container_cpu_limit_low.execute.threshold;
  if (!('@expr/query' in rule.from)) {
    throw new Error('Expected a query source');
  }
  const lowered = lowerAuthoredExpression(
    {
      '@expr/query': {
        from: { query: rule.from['@expr/query'] },
        group_by: 'ContainerName',
        order_by: 'ContainerName',
        select: [
          'ContainerName',
          {
            as: { Recommends: `toUInt8(ifNull((${rule.require}) AND (${rule.value}) > 0.25, 0))` },
          },
        ],
      },
    },
    { timerange: { start, end: start + 120_000 }, timezone: 'UTC', roundTimerange: false },
    clickhouseDialect,
  );
  const query = renderCompiledQuery(
    CLICKHOUSE_COMPILER.compile(instance, lowered.node, lowered.context),
    clickhouseDialect,
  );
  const response = await client.query({
    query: query.sql,
    query_params: query.parameters,
    format: 'JSONEachRow',
    abort_signal: lifetime.signal,
  });
  expect(await response.json()).toEqual(
    cases.map(({ name, expected }) => ({ ContainerName: name, Recommends: expected })),
  );
});
