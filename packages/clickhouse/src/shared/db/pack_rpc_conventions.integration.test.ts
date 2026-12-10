import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestClient } from '../testing/test_client.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';

let client: ClickHouseClientLike;
const lifetime = new AbortController();
beforeAll(() => {
  client = createTestClient();
});
afterAll(async () => {
  lifetime.abort();
  await client.close();
});

type ScalarValue = { value: { expression: string } };
type TracesView = {
  view: {
    tables: {
      traces: { table: { with: { GrpcStatusCode: ScalarValue } } };
      outbound_calls: {
        table: {
          with: {
            RpcSystem: ScalarValue;
            RpcService: ScalarValue;
            RpcMethod: ScalarValue;
            PeerService: ScalarValue;
          };
        };
      };
    };
  };
};
type SpansTemplates = {
  templates: {
    expressions: {
      trace_spans: {
        reference: {
          '@expr/query': {
            select: (string | { as: { SpanMethod?: string; SpanTarget?: string } })[];
          };
        };
      };
    };
  };
};

const view = JSON.parse(
  readFileSync(
    new URL(
      '../../../../../packages/integrations/opentelemetry/frames/views/traces.frame.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as TracesView;
const spans = JSON.parse(
  readFileSync(
    new URL(
      '../../../../../packages/integrations/opentelemetry/frames/spans.templates.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as SpansTemplates;

it('reads the RPC system, service, method, peer and gRPC status of both RPC conventions', async () => {
  const scalars = view.view.tables.outbound_calls.table.with;
  const spanColumns = spans.templates.expressions.trace_spans.reference['@expr/query'].select
    .flatMap((item) => (typeof item === 'string' ? [] : [item.as]))
    .find((columns) => columns.SpanMethod !== undefined && columns.SpanTarget !== undefined);
  // A later select item reads an earlier alias, as a view scalar reads an earlier scalar.
  const response = await client.query({
    query: `SELECT Label,
        ${scalars.RpcSystem.value.expression} AS RpcSystem,
        ${scalars.RpcService.value.expression} AS RpcService,
        ${scalars.RpcMethod.value.expression} AS RpcMethod,
        ${scalars.PeerService.value.expression} AS PeerService,
        ${view.view.tables.traces.table.with.GrpcStatusCode.value.expression} AS GrpcStatusCode,
        ${spanColumns?.SpanMethod} AS SpanMethod,
        ${spanColumns?.SpanTarget} AS SpanTarget
      FROM values('Label String, SpanAttributes Map(String, String)',
        ('pre-1.40 gRPC', map('rpc.system', 'grpc', 'rpc.service', 'shop.Cart', 'rpc.method', 'Get', 'rpc.grpc.status_code', '5')),
        ('1.40 gRPC', map('rpc.system.name', 'grpc', 'rpc.method', 'shop.Cart/Get', 'rpc.response.status_code', 'DEADLINE_EXCEEDED', 'server.address', 'cart')),
        ('1.40 gRPC OK', map('rpc.system.name', 'grpc', 'rpc.method', 'shop.Cart/Get', 'rpc.response.status_code', 'OK')),
        ('1.45 gRPC', map('rpc.system.name', 'grpc', 'rpc.method', 'shop.Cart/Get', 'rpc.status_code', 'UNAUTHENTICATED')),
        ('1.40 gRPC unknown name', map('rpc.system.name', 'grpc', 'rpc.method', 'shop.Cart/Get', 'rpc.response.status_code', 'TEAPOT')),
        ('1.40 Connect', map('rpc.system.name', 'connect_rpc', 'rpc.method', 'flagd.Service/Resolve', 'rpc.response.status_code', 'unavailable')),
        ('1.45 Connect', map('rpc.system.name', 'connectrpc', 'rpc.method', 'flagd.Service/Resolve')),
        ('1.40 Dubbo', map('rpc.system.name', 'dubbo', 'rpc.method', 'org.apache.dubbo.DemoService/sayHello')),
        ('1.40 JSON-RPC', map('rpc.system.name', 'jsonrpc', 'rpc.method', 'tools/list', 'server.address', 'agent.example.com')),
        ('pre-1.40 JSON-RPC', map('rpc.system', 'jsonrpc', 'rpc.method', 'tools/list', 'server.address', 'agent.example.com')),
        ('HTTP', map('http.request.method', 'GET', 'server.address', 'api.example.com')))
      ORDER BY Label`,
    format: 'JSONEachRow',
    abort_signal: lifetime.signal,
  });
  const rows = (await response.json()) as Record<string, string | number | null>[];
  expect(Object.fromEntries(rows.map(({ Label, ...rest }) => [Label, rest]))).toEqual({
    'pre-1.40 gRPC': {
      RpcSystem: 'grpc',
      RpcService: 'shop.Cart',
      RpcMethod: 'Get',
      PeerService: 'shop.Cart',
      GrpcStatusCode: 5,
      SpanMethod: 'Get',
      SpanTarget: 'shop.Cart',
    },
    '1.40 gRPC': {
      RpcSystem: 'grpc',
      RpcService: 'shop.Cart',
      RpcMethod: 'Get',
      PeerService: 'shop.Cart',
      GrpcStatusCode: 4,
      SpanMethod: 'Get',
      SpanTarget: 'shop.Cart',
    },
    '1.40 gRPC OK': {
      RpcSystem: 'grpc',
      RpcService: 'shop.Cart',
      RpcMethod: 'Get',
      PeerService: 'shop.Cart',
      GrpcStatusCode: 0,
      SpanMethod: 'Get',
      SpanTarget: 'shop.Cart',
    },
    '1.45 gRPC': {
      RpcSystem: 'grpc',
      RpcService: 'shop.Cart',
      RpcMethod: 'Get',
      PeerService: 'shop.Cart',
      GrpcStatusCode: 16,
      SpanMethod: 'Get',
      SpanTarget: 'shop.Cart',
    },
    '1.40 gRPC unknown name': {
      RpcSystem: 'grpc',
      RpcService: 'shop.Cart',
      RpcMethod: 'Get',
      PeerService: 'shop.Cart',
      GrpcStatusCode: null,
      SpanMethod: 'Get',
      SpanTarget: 'shop.Cart',
    },
    '1.40 Connect': {
      RpcSystem: 'connect_rpc',
      RpcService: 'flagd.Service',
      RpcMethod: 'Resolve',
      PeerService: 'flagd.Service',
      GrpcStatusCode: null,
      SpanMethod: 'Resolve',
      SpanTarget: 'flagd.Service',
    },
    '1.45 Connect': {
      RpcSystem: 'connectrpc',
      RpcService: 'flagd.Service',
      RpcMethod: 'Resolve',
      PeerService: 'flagd.Service',
      GrpcStatusCode: null,
      SpanMethod: 'Resolve',
      SpanTarget: 'flagd.Service',
    },
    '1.40 Dubbo': {
      RpcSystem: 'dubbo',
      RpcService: 'org.apache.dubbo.DemoService',
      RpcMethod: 'sayHello',
      PeerService: 'org.apache.dubbo.DemoService',
      GrpcStatusCode: null,
      SpanMethod: 'sayHello',
      SpanTarget: 'org.apache.dubbo.DemoService',
    },
    '1.40 JSON-RPC': {
      RpcSystem: 'jsonrpc',
      RpcService: '',
      RpcMethod: 'tools/list',
      PeerService: 'agent.example.com',
      GrpcStatusCode: null,
      SpanMethod: 'tools/list',
      SpanTarget: '',
    },
    'pre-1.40 JSON-RPC': {
      RpcSystem: 'jsonrpc',
      RpcService: '',
      RpcMethod: 'tools/list',
      PeerService: 'agent.example.com',
      GrpcStatusCode: null,
      SpanMethod: 'tools/list',
      SpanTarget: '',
    },
    HTTP: {
      RpcSystem: '',
      RpcService: '',
      RpcMethod: '',
      PeerService: 'api.example.com',
      GrpcStatusCode: null,
      SpanMethod: 'GET',
      SpanTarget: '',
    },
  });
});
