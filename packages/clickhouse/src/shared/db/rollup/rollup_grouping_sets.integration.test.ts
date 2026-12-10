import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DBQueryContext } from '@noemata/frames/shared/db/frame_runtime.ts';
import { structuredQueryToNode } from '@noemata/sql/structured_query_to_node.ts';
import { createTestClient } from '../../testing/test_client.ts';
import { expectRead, RollupDifferential, routes } from '../../testing/rollup_differential.ts';
import { uniqueTestPrefix } from '../../testing/unique_test_prefix.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';

const MINUTE = 60_000;
const WINDOW_START = Date.UTC(2026, 0, 1, 0, 0, 0);
const WINDOW_END = WINDOW_START + 30 * MINUTE;

/** Three operations with one transport each: gRPC, HTTP, and a consumer without either. */
const OPERATIONS = [
  { SpanName: 'checkout.Place', RpcSystem: 'grpc', HttpMethod: '', SpanKind: 'SPAN_KIND_SERVER' },
  { SpanName: 'GET /cart', RpcSystem: '', HttpMethod: 'GET', SpanKind: 'SPAN_KIND_SERVER' },
  { SpanName: 'orders.consume', RpcSystem: '', HttpMethod: '', SpanKind: 'SPAN_KIND_CONSUMER' },
];

/**
 * Named grouping sets in the shape of the `@opentelemetry` service overview:
 * a set per bucket, per bucket and outcome, and per operation, labelled by
 * `GROUPING(…)`. The outcomes set groups by the output alias `Outcome`, and
 * the transport aggregates columns no dimension stores. `IsError` is `NULL`
 * for a span without an HTTP status, as in the pack.
 */
const OVERVIEW = structuredQueryToNode({
  select: [
    '_time_bucket',
    'Operation',
    {
      as: {
        set: { grouping: {} },
        Outcome: "if(IsError, 'Error', 'Ok')",
        Transport:
          "multiIf(countIf(RpcSystem != '') > 0, anyIf(RpcSystem, RpcSystem != ''), countIf(HttpMethod != '') > 0, 'http', lower(any(SpanKind)))",
        OperationLabel: 'substring(Operation, 1, 6)',
      },
    },
    'Requests',
    'FirstSeen',
  ],
  from: 'spans',
  group_by: {
    grouping_sets: {
      buckets: ['_time_bucket'],
      outcomes: ['_time_bucket', 'Outcome'],
      operations: ['Operation'],
    },
  },
  order_by: { by: { set: 'asc', _time_bucket: 'asc', Outcome: 'asc', Operation: 'asc' } },
});

describe('grouping sets over a rollup (ClickHouse integration)', () => {
  let client: ClickHouseClientLike;
  let source = '';
  let differential: RollupDifferential;

  beforeAll(async () => {
    client = createTestClient();
    source = uniqueTestPrefix('otel_grouping_sets');
    await client.command({
      query: `CREATE TABLE ${source} (
        Timestamp DateTime64(9, 'UTC'), ServiceName LowCardinality(String),
        SpanName LowCardinality(String), SpanKind LowCardinality(String),
        StatusCode LowCardinality(String), HttpStatusCode Nullable(UInt16),
        RpcSystem LowCardinality(String), HttpMethod LowCardinality(String)
      ) ENGINE = MergeTree ORDER BY (ServiceName, Timestamp)`,
    });
    const rows: Record<string, unknown>[] = [];
    for (let at = WINDOW_START, k = 0; at < WINDOW_END; at += 10_000, k++) {
      const operation = OPERATIONS[k % OPERATIONS.length]!;
      rows.push({
        Timestamp: new Date(at).toISOString().replace('T', ' ').replace('Z', ''),
        ServiceName: 'checkout',
        ...operation,
        StatusCode: k % 7 === 0 ? 'Error' : 'Ok',
        HttpStatusCode: operation.HttpMethod === '' ? null : k % 11 === 0 ? 503 : 200,
      });
    }
    differential = await RollupDifferential.create({
      client,
      source,
      frame: 'views/spans',
      cutoverMs: 0,
      backfillFromMs: 0,
      insert: async (phase) => {
        if (phase === 'after') {
          await client.insert({ table: source, values: rows, format: 'JSONEachRow' });
        }
      },
      files: {
        '@frames/views/spans.frame.json': {
          view: {
            tables: {
              spans: {
                table: {
                  from: source,
                  timestamp: 'Timestamp',
                  with: {
                    Operation: 'SpanName',
                    IsError: "lower(StatusCode) = 'error' OR HttpStatusCode >= 500",
                    Requests: 'count()',
                    FirstSeen: 'min(Timestamp)',
                  },
                },
              },
            },
          },
        },
        '@frames/views/spans/acceleration.resources.json': {
          resources: {
            entry_requests: {
              enabled: true,
              rollup: {
                from: 'spans',
                dimensions: ['ServiceName', 'Operation', 'IsError'],
                measures: [
                  'Requests',
                  'FirstSeen',
                  {
                    as: {
                      RpcSpanCount: "countIf(RpcSystem != '')",
                      AnyRpcSystem: "anyIf(RpcSystem, RpcSystem != '')",
                      HttpSpanCount: "countIf(HttpMethod != '')",
                      AnySpanKind: 'any(SpanKind)',
                    },
                  },
                ],
                variants: { '1m': { grain: '1m' } },
              },
            },
          },
        },
      },
    });
  });

  afterAll(async () => {
    await differential?.[Symbol.asyncDispose]();
    await client.command({ query: `DROP TABLE IF EXISTS ${source}` });
    await client.close();
  });

  const CONTEXT: DBQueryContext = {
    timerange: { start: WINDOW_START, end: WINDOW_END },
    resolution: { interval: { value: 5, unit: 'minutes' } },
    interval: { value: 5, unit: 'minutes' },
  };
  const EDGES: DBQueryContext = {
    ...CONTEXT,
    timerange: { start: WINDOW_START + 17_000, end: WINDOW_END - 23_000 },
  };

  it.each([
    ['an aligned window', CONTEXT, routes()],
    ['a window with raw edge rows', EDGES, routes('both')],
  ])('returns the raw rows of every set over %s', async (_, context, intent) => {
    const result = await differential.compare(OVERVIEW, context);
    expect(new Set(result.raw.rows.map((row) => row.set))).toEqual(
      new Set(['buckets', 'outcomes', 'operations']),
    );
    expectRead(differential, intent, result);
  });
});
