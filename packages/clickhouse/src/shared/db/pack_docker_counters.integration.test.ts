import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { frameDocumentKind } from '@noemata/frames/shared/document/frame_document_kind.ts';
import { FrameViews } from '@noemata/frames/shared/testing/frame_views.ts';
import { UNSCOPED } from '@noemata/frames/shared/view/model/view_scope.ts';
import { structuredQueryToNode } from '@noemata/sql/structured_query_to_node.ts';
import { renderCompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { DetectionThreshold } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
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
const table = `docker_counters_${crypto.randomUUID().replaceAll('-', '')}`;
let client: ClickHouseClientLike;
let instance: ViewInstanceNode;

beforeAll(async () => {
  client = createTestClient();
  await client.command({
    query: `CREATE TABLE ${table} (
    ServiceName String, ResourceAttributes Map(String, String), MetricName String,
    Attributes Map(String, String), TimeUnix DateTime64(9, 'UTC'),
    StartTimeUnix DateTime64(9, 'UTC'), Value Float64
  ) ENGINE = Memory`,
    abort_signal: lifetime.signal,
  });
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
      readFileSync(
        new URL(`opentelemetry/frames/views/${name}.frame.json`, root),
        'utf8',
      ).replaceAll('otel_metrics_sum', table),
      { path: `@frames/@opentelemetry/views/${name}.frame.json`, cached: testInterning.cached },
    );
  }, clickhouseViewDialect).view(document);
  instance = unroutedInstance(view.parameterize(UNSCOPED));
});

afterAll(async () => {
  lifetime.abort();
  await client.command({ query: `DROP TABLE ${table}` });
  await client.close();
});

it.for(['container_network_errors', 'container_oom'] as const)(
  '%s sums independent increases and credits resets and new series',
  async (ruleName) => {
    const network = ruleName === 'container_network_errors';
    const series = (
      container: string,
      id: string,
      direction: string,
      networkInterface: string,
      points: Array<[number, number]>,
      epoch = -3600,
    ) =>
      points.map(([seconds, value]) => ({
        ServiceName: 'docker',
        ResourceAttributes: {
          'container.name': container,
          'container.id': network ? id : `${id}-${direction}-${networkInterface}`,
        },
        MetricName: network
          ? `container.network.io.usage.${direction}_errors`
          : 'container.memory.fails',
        Attributes: network ? { interface: networkInterface } : {},
        TimeUnix: at(seconds),
        StartTimeUnix: at(epoch),
        Value: value,
      }));
    await client.insert({
      table,
      format: 'JSONEachRow',
      abort_signal: lifetime.signal,
      values: [
        ...series('stable', 'a', 'rx', 'eth0', [
          [0, 100],
          [30, 100],
        ]),
        ...series('stable', 'a', 'tx', 'eth0', [
          [0, 20],
          [30, 20],
        ]),
        ...series('stable', 'a', 'rx', 'eth1', [
          [0, 300],
          [30, 300],
        ]),
        ...series('increased', 'b', 'rx', 'eth0', [
          [0, 100],
          [30, 103],
        ]),
        ...series('increased', 'b', 'tx', 'eth0', [
          [0, 20],
          [30, 22],
        ]),
        ...series('increased', 'b', 'rx', 'eth1', [
          [0, 300],
          [30, 307],
        ]),
        ...series('reset', 'c', 'rx', 'eth0', [
          [0, 100],
          [30, 105],
        ]),
        ...series(
          'reset',
          'c',
          'rx',
          'eth0',
          [
            [60, 2],
            [90, 4],
          ],
          60,
        ),
        ...series('born', 'd', 'rx', 'eth0', [[30, 6]], 30),
        ...series('reused-name', 'old', 'rx', 'eth0', [
          [0, 100],
          [30, 100],
        ]),
        ...series('reused-name', 'new', 'rx', 'eth0', [
          [60, 20],
          [90, 20],
        ]),
        ...series('unrelated', 'e', 'rx', 'eth0', [
          [0, 0],
          [30, 10000],
        ]).map((point) => ({ ...point, MetricName: 'container.network.io.usage.rx_bytes' })),
      ],
    });
    const detectors = JSON.parse(
      readFileSync(new URL('detectors.workflows.json', dockerPack), 'utf8'),
    ) as {
      workflows: {
        container_network_errors: { execute: { threshold: DetectionThreshold } };
        container_oom: { execute: { threshold: DetectionThreshold } };
      };
    };
    const rule = detectors.workflows[ruleName].execute.threshold;
    const query = renderCompiledQuery(
      CLICKHOUSE_COMPILER.compile(
        instance,
        structuredQueryToNode({
          from: 'metrics_sum',
          select: ['ContainerName', { as: { Errors: rule.value } }],
          where: rule.where,
          group_by: 'ContainerName',
          order_by: 'ContainerName',
        }),
        { timerange: { start, end: start + 120_000 } },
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
      { ContainerName: 'born', Errors: 6 },
      { ContainerName: 'increased', Errors: 12 },
      { ContainerName: 'reset', Errors: 9 },
      { ContainerName: 'reused-name', Errors: 0 },
      { ContainerName: 'stable', Errors: 0 },
    ]);
    const emptyQuery = renderCompiledQuery(
      CLICKHOUSE_COMPILER.compile(
        instance,
        structuredQueryToNode({
          from: 'metrics_sum',
          select: ['ContainerName', { as: { Errors: rule.value } }],
          where: rule.where,
          group_by: 'ContainerName',
        }),
        { timerange: { start: start + 120_000, end: start + 240_000 } },
      ),
      clickhouseDialect,
    );
    const empty = await client.query({
      query: emptyQuery.sql,
      query_params: emptyQuery.parameters,
      format: 'JSONEachRow',
      abort_signal: lifetime.signal,
    });
    expect(await empty.json()).toEqual([]);
  },
);
