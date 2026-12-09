import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DBQueryContext } from '@noemata/frames/shared/db/frame_runtime.ts';
import { structuredQueryToNode } from '@noemata/sql/structured_query_to_node.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { q } from '@noemata/sql/query_node.ts';
import { createTestClient } from '../../testing/test_client.ts';
import {
  expectRead,
  readsRaw,
  RollupDifferential,
  routes,
} from '../../testing/rollup_differential.ts';
import { uniqueTestPrefix } from '../../testing/unique_test_prefix.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';

const MINUTE = 60_000;
const WINDOW_START = Date.UTC(2026, 0, 1, 0, 0, 0);
const WINDOW_END = WINDOW_START + 30 * MINUTE;

/** Aggregate states stored by the rollup. */
const STORED: Record<string, string> = {
  Requests: 'count()',
  Total: 'sum(Duration)',
  Fastest: 'min(Duration)',
  Slowest: 'max(Duration)',
  SlowestOrNull: 'maxOrNull(Duration)',
  Mean: 'avg(Duration)',
  Callers: 'uniq(Caller)',
  Tags: 'uniq(Tag)',
  Last: 'argMax(Value, Timestamp)',
  LastOrNull: 'argMaxOrNull(Value, Timestamp)',
  // A sketch that the raw read computes the same way.
  Latency: 'quantileDD(0.01, 0.9)(Duration)',
  // States of calls with a condition over a column no dimension stores.
  SlowCount: 'countIf(Duration > 100)',
  SlowTotal: 'sumIf(Duration, Duration > 100)',
};

/** Conditional aggregate expressions used by the queries. */
const CONDITIONAL: Record<string, string> = {
  errors: "countIf(StatusCode = 'Error')",
  unsetOrNull: "countOrNullIf(StatusCode = 'Unset')",
  errorTime: "sumIf(Duration, StatusCode = 'Error')",
  fastestCpu: "minIf(Duration, MetricName = 'cpu')",
  slowestCpuError: "maxIf(Duration, StatusCode = 'Error' AND MetricName = 'cpu')",
  slowestUnset: "maxOrNullIf(Duration, StatusCode = 'Unset')",
  meanOk: "avgIf(Duration, StatusCode != 'Error')",
  cpuCallers: "uniqIf(Caller, MetricName = 'cpu')",
  tags: 'uniq(Tag)',
  errorTags: "uniqIf(Tag, StatusCode = 'Error')",
  unsetTags: "uniqIf(Tag, StatusCode = 'Unset')",
  unsetTagsOrNull: "uniqOrNullIf(Tag, StatusCode = 'Unset')",
  lastCpu: "argMaxIf(Value, Timestamp, MetricName = 'cpu')",
  lastDisk: "argMaxIfOrNull(Value, Timestamp, MetricName = 'disk')",
  lastNone: "argMaxIfOrNull(Value, Timestamp, MetricName = 'none')",
  // `IsError` is a scalar of the view table over the `StatusCode` dimension.
  derivedErrors: 'countIf(IsError)',
  errorLatency: 'quantileDDIf(0.01, 0.9)(Duration, IsError)',
};

/** Input accepted by `structuredQueryToNode`. */
type Query = Parameters<typeof structuredQueryToNode>[0];

const QUERIES: Record<string, Query> = {
  grouped: {
    select: ['ServiceName', { as: CONDITIONAL }],
    from: 'spans',
    group_by: ['ServiceName'],
    order_by: { by: { ServiceName: 'asc' } },
  },
  bucketed: {
    select: ['_time_bucket', { as: CONDITIONAL }],
    from: 'spans',
    group_by: ['_time_bucket'],
    order_by: { by: { _time_bucket: 'asc' } },
  },
  total: { select: [{ as: CONDITIONAL }], from: 'spans' },
  empty: { select: [{ as: CONDITIONAL }], from: 'spans', where: "ServiceName = 'none'" },
  ordered: {
    select: ['ServiceName', { as: { errors: CONDITIONAL.errors! } }],
    from: 'spans',
    group_by: ['ServiceName'],
    order_by: { by: { errors: 'desc' } },
  },
  undimensioned: {
    select: ['ServiceName', { as: { slow: 'countIf(Duration > 50)' } }],
    from: 'spans',
    group_by: ['ServiceName'],
    order_by: { by: { ServiceName: 'asc' } },
  },
};

/** Queries that write the stored aggregates themselves, whose states the rollup stores. */
const STORED_QUERIES: Record<string, Query> = {
  grouped: {
    select: ['ServiceName', { as: STORED }],
    from: 'spans',
    group_by: ['ServiceName'],
    order_by: { by: { ServiceName: 'asc' } },
  },
  bucketed: {
    select: ['_time_bucket', { as: STORED }],
    from: 'spans',
    group_by: ['_time_bucket'],
    order_by: { by: { _time_bucket: 'asc' } },
  },
  total: { select: [{ as: STORED }], from: 'spans' },
  empty: { select: [{ as: STORED }], from: 'spans', where: "ServiceName = 'none'" },
};

/**
 * Aggregates that a query writes itself over a rollup that stores the
 * unconditional states under `as` names. A query of the stored aggregates
 * reads the rollup. A conditional aggregate whose condition reads only
 * dimensions reads the unconditional state, merged over the stored rows that
 * hold the condition. A condition over a column no dimension stores reads the
 * raw table.
 */
describe('conditional aggregates over rollup dimensions (ClickHouse integration)', () => {
  let client: ClickHouseClientLike;
  let source = '';
  let differential: RollupDifferential;

  beforeAll(async () => {
    client = createTestClient();
    source = uniqueTestPrefix('otel_conditional');
    await client.command({
      query: `CREATE TABLE ${source} (
        Timestamp DateTime64(9, 'UTC'), ServiceName LowCardinality(String),
        StatusCode LowCardinality(String), MetricName LowCardinality(String),
        Caller String, Tag Nullable(String), Duration Float64, Value Nullable(Float64)
      ) ENGINE = MergeTree ORDER BY (ServiceName, Timestamp)`,
    });
    const rows: Record<string, unknown>[] = [];
    for (let at = WINDOW_START, k = 0; at < WINDOW_END; at += 3_000, k++) {
      const service = ['cart', 'checkout', 'search'][k % 3]!;
      // `Unset` rows occur only in `search`. `disk` rows occur only in `cart`.
      // Half of the `disk` rows have a NULL value.
      const metric = service === 'cart' && k % 4 === 0 ? 'disk' : k % 2 === 0 ? 'cpu' : 'mem';
      rows.push({
        Timestamp: new Date(at).toISOString().replace('T', ' ').replace('Z', ''),
        ServiceName: service,
        StatusCode: service === 'search' && k % 5 === 0 ? 'Unset' : k % 7 === 0 ? 'Error' : 'Ok',
        MetricName: metric,
        Caller: `caller-${k % 11}`,
        // `checkout` rows and `Unset` rows hold no tag.
        Tag:
          service === 'checkout' || (service === 'search' && k % 5 === 0) ? null : `tag-${k % 4}`,
        Duration: (k * 37) % 400,
        Value: metric === 'disk' && k % 8 === 0 ? null : (k * 13) % 97,
      });
    }
    differential = await RollupDifferential.create({
      client,
      source,
      frame: 'views/spans',
      // The materialized view fills the rollup from every row.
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
                    IsError: "StatusCode = 'Error'",
                    // Aggregate scalars that the rollup does not list.
                    ErrorCount: 'countIf(IsError)',
                    CpuTime: "sumIf(Duration, MetricName = 'cpu')",
                    ErrorTags: 'uniqIf(Tag, IsError)',
                    ErrorShare: 'countIf(IsError) / count()',
                  },
                },
              },
            },
          },
        },
        '@frames/views/spans/acceleration.resources.json': {
          resources: {
            by_status: {
              enabled: true,
              rollup: {
                from: 'spans',
                dimensions: ['ServiceName', 'StatusCode', 'MetricName'],
                measures: [{ as: STORED }],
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

  it.each(['grouped', 'bucketed', 'total', 'empty', 'ordered'])(
    'reads the unconditional states filtered by the conditions for the %s query, aligned and with edges',
    async (name) => {
      for (const [context, edges] of [
        [CONTEXT, 'none'],
        [EDGES, 'both'],
      ] as const) {
        const result = await differential.compare(structuredQueryToNode(QUERIES[name]!), context);
        expect(result.raw.rows.length).toBeGreaterThan(0);
        expectRead(differential, routes(edges), result);
      }
    },
  );

  it.each(['grouped', 'bucketed', 'total', 'empty'])(
    'reads the stored states for the %s query of the stored aggregates, aligned and with edges',
    async (name) => {
      for (const [context, edges] of [
        [CONTEXT, 'none'],
        [EDGES, 'both'],
      ] as const) {
        const query = structuredQueryToNode(STORED_QUERIES[name]!);
        const result = await differential.compare(query, context);
        expect(result.raw.rows.length).toBeGreaterThan(0);
        expectRead(differential, routes(edges), result);
      }
    },
  );

  it('reads the aggregate scalars that the rollup does not list from the states of their calls', async () => {
    const named = ['ErrorCount', 'CpuTime', 'ErrorTags', 'ErrorShare'];
    const queries: Query[] = [
      {
        select: ['ServiceName', ...named],
        from: 'spans',
        group_by: ['ServiceName'],
        order_by: { by: { ServiceName: 'asc' } },
      },
      { select: named, from: 'spans' },
    ];
    for (const query of queries) {
      for (const [context, edges] of [
        [CONTEXT, 'none'],
        [EDGES, 'both'],
      ] as const) {
        const result = await differential.compare(structuredQueryToNode(query), context);
        expect(result.raw.rows.length).toBeGreaterThan(0);
        expectRead(differential, routes(edges), result);
      }
    }
  });

  it('returns each group value and NULL when a condition matches no rows', async () => {
    const result = await differential.compare(structuredQueryToNode(QUERIES.grouped!), CONTEXT);
    expectRead(differential, routes(), result);
    expect(
      result.raw.rows.map(
        ({ ServiceName, unsetOrNull, slowestUnset, lastDisk, lastNone, tags, unsetTags }) => ({
          ServiceName,
          unset: unsetOrNull === null ? null : Number(unsetOrNull),
          slowestUnset,
          lastDisk,
          lastNone,
          tags: Number(tags),
          unsetTags: Number(unsetTags),
        }),
      ),
    ).toEqual([
      {
        ServiceName: 'cart',
        lastDisk: 78,
        lastNone: null,
        slowestUnset: null,
        tags: 4,
        unset: null,
        unsetTags: 0,
      },
      {
        ServiceName: 'checkout',
        lastDisk: null,
        lastNone: null,
        slowestUnset: null,
        tags: 0,
        unset: null,
        unsetTags: 0,
      },
      {
        ServiceName: 'search',
        lastDisk: null,
        lastNone: null,
        slowestUnset: 395,
        tags: 4,
        unset: 40,
        unsetTags: 0,
      },
    ]);
  });

  // ClickHouse rejects a FILTER clause on a call with the `If` combinator, so a call with the
  // clause reads the state of the call with its condition as that combinator.
  it('reads a call with a FILTER clause from the state stored for its condition as an If combinator', async () => {
    const calls = [
      'count() FILTER (WHERE Duration > 100) AS slow',
      'sum(Duration) FILTER (WHERE Duration > 100) AS slowTime',
    ];
    for (const sql of [
      `SELECT ServiceName, ${calls.join(', ')} FROM spans GROUP BY ServiceName ORDER BY ServiceName`,
      `SELECT ${calls.join(', ')} FROM spans`,
    ]) {
      for (const [context, edges] of [
        [CONTEXT, 'none'],
        [EDGES, 'both'],
      ] as const) {
        const result = await differential.compare(
          clickhouseDialect.parseOrThrow(q.uncached, sql),
          context,
        );
        expect(result.raw.rows.length).toBeGreaterThan(0);
        expectRead(differential, routes(edges), result);
      }
    }
  });

  it('reads the raw table when no dimension holds the condition', async () => {
    // The condition reads `Duration`, which no dimension stores.
    expectRead(
      differential,
      readsRaw('measure'),
      await differential.compare(structuredQueryToNode(QUERIES.undimensioned!), CONTEXT),
    );
  });
});
