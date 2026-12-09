import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { frameDocumentKind } from '@noemata/frames/shared/document/frame_document_kind.ts';
import { FrameViews } from '@noemata/frames/shared/testing/frame_views.ts';
import { UNSCOPED } from '@noemata/frames/shared/view/model/view_scope.ts';
import {
  structuredQueryToNode,
  type NodeStructuredSelect,
} from '@noemata/sql/structured_query_to_node.ts';
import { renderCompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { ViewInstanceNode } from '@noemata/frames/shared/view/model/view_instance_node.ts';
import { unroutedInstance } from '@noemata/frames/shared/testing/compile_view.ts';
import { MergedDocument } from '@noemata/frames/shared/document/merged_document.ts';
import { createTestClient } from '../testing/test_client.ts';
import { CLICKHOUSE_COMPILER } from '../testing/clickhouse_compiler_driver.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';
import { clickhouseViewDialect } from './query_compiler/lower_measures.ts';

const root = new URL('../../../../../packages/integrations/opentelemetry/frames/', import.meta.url);
const start = Date.UTC(2026, 0, 1);
const at = (seconds: number) =>
  new Date(start + seconds * 1000).toISOString().replace('T', ' ').replace('Z', '');
const lifetime = new AbortController();
const table = `network_flows_${crypto.randomUUID().replaceAll('-', '')}`;
let client: ClickHouseClientLike;
let instance: ViewInstanceNode;

/** One end of a flow as OBI v0.15.2 reports it. A `Node` endpoint has no node name attribute. */
interface Endpoint {
  readonly type: string;
  readonly name: string;
  readonly node: string;
  readonly zone: string;
}

const pod = (name: string, node: string, zone: string): Endpoint => ({
  type: 'Deployment',
  name,
  node,
  zone,
});
const node = (name: string, zone: string): Endpoint => ({ type: 'Node', name, node: '', zone });
const service = (name: string): Endpoint => ({ type: 'Service', name, node: '', zone: '' });
const outside: Endpoint = { type: '', name: '', node: '', zone: '' };

/**
 * Flows shaped like the rows of the GKE demo and a three-agent k3d cluster:
 * the nodes on both ends of a flow between different nodes report it, and
 * the client's node also reports a ClusterIP flow with a `Service` endpoint.
 */
const FLOWS: ReadonlyArray<{
  src: Endpoint;
  dst: Endpoint;
  direction: string;
  reporters: readonly string[];
  bytes: number;
}> = [
  {
    src: pod('client', 'node-a', 'zone-a'),
    dst: pod('server', 'node-b', 'zone-b'),
    direction: 'request',
    reporters: ['10.0.0.1', '10.0.0.2'],
    bytes: 100,
  },
  {
    src: pod('server', 'node-b', 'zone-b'),
    dst: pod('client', 'node-a', 'zone-a'),
    direction: 'response',
    reporters: ['10.0.0.1', '10.0.0.2'],
    bytes: 1000,
  },
  {
    src: pod('client', 'node-a', 'zone-a'),
    dst: service('server'),
    direction: 'request',
    reporters: ['10.0.0.1'],
    bytes: 100,
  },
  {
    src: pod('neighbour', 'node-b', 'zone-b'),
    dst: pod('server', 'node-b', 'zone-b'),
    direction: 'request',
    reporters: ['10.0.0.2'],
    bytes: 50,
  },
  {
    src: node('node-a', 'zone-a'),
    dst: pod('server', 'node-b', 'zone-b'),
    direction: 'request',
    reporters: ['10.0.0.1', '10.0.0.2'],
    bytes: 30,
  },
  {
    src: node('node-b', 'zone-b'),
    dst: node('node-a', 'zone-a'),
    direction: 'request',
    reporters: ['10.0.0.1', '10.0.0.2'],
    bytes: 1000,
  },
  {
    src: pod('client', 'node-a', 'zone-a'),
    dst: outside,
    direction: 'request',
    reporters: ['10.0.0.1'],
    bytes: 70,
  },
];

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
    readFileSync(new URL('views/metrics_sum.frame.json', root), 'utf8').replaceAll(
      'otel_metrics_sum',
      table,
    ),
    { path: '@frames/@opentelemetry/views/metrics_sum.frame.json', cached: testInterning.cached },
  );
  const view = await new FrameViews(async (ref) => {
    throw new Error(`Unexpected import: ${ref}`);
  }, clickhouseViewDialect).view(document);
  instance = unroutedInstance(view.parameterize(UNSCOPED));
  const attributes = (src: Endpoint, dst: Endpoint, direction: string, reporter: string) => ({
    'k8s.cluster.name': 'cluster',
    direction,
    'k8s.src.namespace': src.type === 'Node' ? '' : 'app',
    'k8s.src.owner.name': src.name,
    'k8s.src.owner.type': src.type,
    'k8s.src.node.name': src.node,
    'k8s.dst.namespace': dst.type === 'Node' ? '' : 'app',
    'k8s.dst.owner.name': dst.name,
    'k8s.dst.owner.type': dst.type,
    'k8s.dst.node.name': dst.node,
    'src.zone': src.zone,
    'dst.zone': dst.zone,
    'obi.ip': reporter,
  });
  await client.insert({
    table,
    format: 'JSONEachRow',
    abort_signal: lifetime.signal,
    values: FLOWS.flatMap((flow) =>
      flow.reporters.flatMap((reporter) =>
        (
          [
            ['obi.network.flow.bytes', flow.bytes],
            ['obi.network.flow.packets', flow.bytes / 10],
          ] as const
        ).flatMap(([metric, increase]) =>
          [0, 60].map((seconds) => ({
            ServiceName: '',
            ResourceAttributes: {},
            MetricName: metric,
            Attributes: attributes(flow.src, flow.dst, flow.direction, reporter),
            TimeUnix: at(seconds),
            StartTimeUnix: at(-3600),
            Value: 5000 + (seconds === 0 ? 0 : increase),
          })),
        ),
      ),
    ),
  });
});

afterAll(async () => {
  lifetime.abort();
  await client.command({ query: `DROP TABLE ${table}` });
  await client.close();
});

async function run(query: NodeStructuredSelect): Promise<Array<Record<string, unknown>>> {
  const compiled = renderCompiledQuery(
    CLICKHOUSE_COMPILER.compile(instance, structuredQueryToNode(query), {
      timerange: { start, end: start + 120_000 },
    }),
    clickhouseDialect,
  );
  const response = await client.query({
    query: compiled.sql,
    query_params: compiled.parameters,
    format: 'JSONEachRow',
    abort_signal: lifetime.signal,
  });
  return response.json();
}

it('counts a flow between different nodes once across its two reporters', async () => {
  const rows = await run({
    from: 'network_flows',
    select: [
      { as: { Edge: "concat(ClientOwnerName, ' -> ', ServerOwnerName)" } },
      'IsCrossNode',
      'FlowBytesDelta',
      'FlowRequestBytesDelta',
      'FlowResponseBytesDelta',
      'InterZoneBytesDelta',
      'FlowPacketsDelta',
    ],
    group_by: ['Edge', 'IsCrossNode'],
    order_by: 'Edge',
  });
  expect(Object.fromEntries(rows.map(({ Edge, ...row }) => [Edge, row]))).toEqual({
    'client -> ': {
      IsCrossNode: 0,
      FlowBytesDelta: 70,
      FlowRequestBytesDelta: 70,
      FlowResponseBytesDelta: 0,
      InterZoneBytesDelta: 0,
      FlowPacketsDelta: 7,
    },
    'client -> server': {
      IsCrossNode: 1,
      FlowBytesDelta: 1100,
      FlowRequestBytesDelta: 100,
      FlowResponseBytesDelta: 1000,
      InterZoneBytesDelta: 1100,
      FlowPacketsDelta: 110,
    },
    'neighbour -> server': {
      IsCrossNode: 0,
      FlowBytesDelta: 50,
      FlowRequestBytesDelta: 50,
      FlowResponseBytesDelta: 0,
      InterZoneBytesDelta: 0,
      FlowPacketsDelta: 5,
    },
    'node-a -> server': {
      IsCrossNode: 1,
      FlowBytesDelta: 30,
      FlowRequestBytesDelta: 30,
      FlowResponseBytesDelta: 0,
      InterZoneBytesDelta: 30,
      FlowPacketsDelta: 3,
    },
    'node-b -> node-a': {
      IsCrossNode: 1,
      FlowBytesDelta: 1000,
      FlowRequestBytesDelta: 1000,
      FlowResponseBytesDelta: 0,
      InterZoneBytesDelta: 0,
      FlowPacketsDelta: 100,
    },
  });
});

it('divides cross-zone bytes by the bytes with a zone on both ends', async () => {
  const templates = JSON.parse(
    readFileSync(new URL('k8s/network.templates.json', root), 'utf8'),
  ) as {
    templates: {
      expressions: {
        inter_zone_totals: {
          reference: { '@expr/query': { from: { query: NodeStructuredSelect } } };
        };
      };
    };
  };
  const totals =
    templates.templates.expressions.inter_zone_totals.reference['@expr/query'].from.query;
  expect(await run({ ...totals, from: 'network_flows' })).toEqual([
    { InterZoneBytes: 1130, FlowBytes: 1180, ZoneLabel: '2 zones with flows' },
  ]);
});
