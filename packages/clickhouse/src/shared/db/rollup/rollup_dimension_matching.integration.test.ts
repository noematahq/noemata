import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { DBQueryContext } from '@noemata/frames/shared/db/frame_runtime.ts';
import { structuredQueryToNode } from '@noemata/sql/structured_query_to_node.ts';
import { q, type QueryNode } from '@noemata/sql/query_node.ts';
import { createTestClient } from '../../testing/test_client.ts';
import {
  expectRead,
  readsRaw,
  RollupDifferential,
  routes,
  untilCanonicalKeys,
  type RollupIntent,
} from '../../testing/rollup_differential.ts';
import { uniqueTestPrefix } from '../../testing/unique_test_prefix.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';

/** Input accepted by `structuredQueryToNode`. */
type Query = Parameters<typeof structuredQueryToNode>[0];

const MINUTE = 60_000;
/** Query window aligned to 5-minute bucket boundaries. */
const WINDOW_START = Date.UTC(2026, 0, 1, 0, 0, 0);
const WINDOW_END = WINDOW_START + 30 * MINUTE;

const SCALARS = {
  Pod: "ResourceAttributes['k8s.pod.name']",
  IsError: "equals('Error', StatusCode)",
  Succeeded: 'NOT IsError',
  IsSlow: 'Duration > 300',
  Requests: 'count()',
  // The rollup's dimensions: the same definitions as `Pod` and `IsError`, under other names.
  pod: "ResourceAttributes['k8s.pod.name']",
  failed: "StatusCode = 'Error'",
};

/**
 * A rollup whose dimensions `pod` and `failed` define what the view's `Pod`
 * and `IsError` define under other names. A level that names the dimensions
 * reads the rollup, and so does a filter that names the other scalars or
 * spells their definitions, whose conjunct has a dimension's definition key.
 * A grouping set, and an item whose alias names the scalar it reads, read the
 * raw rows until expressions are matched below whole conjuncts and elements.
 */
describe('rollup dimension matching (ClickHouse integration)', () => {
  let client: ClickHouseClientLike;
  let source = '';
  let differential: RollupDifferential;

  beforeAll(async () => {
    client = createTestClient();
    source = uniqueTestPrefix('otel_dimension_source');
    await client.command({
      query: `CREATE TABLE ${source} (
        Timestamp DateTime64(9, 'UTC'), ServiceName LowCardinality(String),
        StatusCode LowCardinality(String), Duration Float64,
        ResourceAttributes Map(LowCardinality(String), String)
      ) ENGINE = MergeTree ORDER BY (ServiceName, Timestamp)`,
    });
    const rows: Record<string, unknown>[] = [];
    for (let at = WINDOW_START, k = 0; at < WINDOW_END; at += 10_000, k++) {
      rows.push({
        Timestamp: new Date(at).toISOString().replace('T', ' ').replace('Z', ''),
        ServiceName: k % 3 === 0 ? 'cart' : 'checkout',
        StatusCode: k % 5 === 0 ? 'Error' : 'Ok',
        Duration: (k * 37) % 400,
        ResourceAttributes: { 'k8s.pod.name': `pod-${k % 4}` },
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
              spans: { table: { from: source, timestamp: 'Timestamp', with: SCALARS } },
            },
          },
        },
        '@frames/views/spans/acceleration.resources.json': {
          resources: {
            by_status: {
              enabled: true,
              rollup: {
                from: 'spans',
                dimensions: ['ServiceName', 'pod', 'failed'],
                measures: ['Requests'],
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

  const node = (query: Query | string): QueryNode =>
    typeof query === 'string'
      ? clickhouseDialect.parseOrThrow(q.uncached, query)
      : structuredQueryToNode(query);

  /** Requests per 5-minute bucket and service for rows matching `where`. */
  const perService = (where: string): Query => ({
    select: ['_time_bucket', 'ServiceName', 'Requests'],
    from: 'spans',
    where,
    group_by: ['_time_bucket', 'ServiceName'],
    order_by: { by: { _time_bucket: 'asc', ServiceName: 'asc' } },
  });

  /** Named grouping sets over `pod` with a set label. */
  const namedSets = (pod: string): Query => ({
    select: ['_time_bucket', { as: { set: { grouping: {} } } }, 'ServiceName', pod, 'Requests'],
    from: 'spans',
    group_by: {
      grouping_sets: {
        pods: ['_time_bucket', 'ServiceName', pod],
        services: ['_time_bucket', 'ServiceName'],
        buckets: ['_time_bucket'],
      },
    },
    order_by: { by: { _time_bucket: 'asc', set: 'asc', ServiceName: 'asc', [pod]: 'asc' } },
  });

  /** Positional grouping sets over `failed` with a grand total. */
  const positionalSets = (failed: string): Query => ({
    select: [{ as: { set: { grouping: {} } } }, 'ServiceName', failed, 'Requests'],
    from: 'spans',
    group_by: { grouping_sets: [['ServiceName', failed], [failed], []] },
    order_by: { by: { set: 'asc', ServiceName: 'asc', [failed]: 'asc' } },
  });

  it.each<[string, Query | string, RollupIntent]>([
    ['a filter by a dimension name', perService('failed'), routes()],
    [
      'a group by a dimension name',
      {
        select: ['failed', 'Requests'],
        from: 'spans',
        group_by: ['failed'],
        order_by: { by: { failed: 'asc' } },
      },
      routes(),
    ],
    ['named grouping sets over a dimension name', namedSets('pod'), routes()],
    ['positional grouping sets over a dimension name', positionalSets('failed'), routes()],
    // A conjunct whose names no dimension answers reads the dimension of its definition key.
    ['a filter with swapped operands', perService("'Error' = StatusCode"), routes()],
    ['a filter spelled as a function', perService("equals(StatusCode, 'Error')"), routes()],
    ['a filter by a scalar whose body the dimension stores', perService('IsError'), routes()],
    [
      'a filter by a scalar over that scalar',
      perService('Succeeded'),
      untilCanonicalKeys('dimension'),
    ],
    [
      'a group by a scalar whose body the dimension stores',
      {
        select: ['IsError', 'Requests'],
        from: 'spans',
        group_by: ['IsError'],
        order_by: { by: { IsError: 'asc' } },
      },
      // The item without an alias would read as `failed` and change its output column name.
      readsRaw('output_name'),
    ],
    [
      'a group by an aliased scalar whose body the dimension stores',
      {
        select: [{ as: { flag: 'IsError' } }, 'Requests'],
        from: 'spans',
        group_by: ['flag'],
        order_by: { by: { flag: 'asc' } },
      },
      routes(),
    ],
    [
      'an aliased item that reads the scalar its alias names',
      {
        select: [{ as: { Pod: 'upper(Pod)' } }, 'Requests'],
        from: 'spans',
        group_by: ['Pod'],
        order_by: { by: { Pod: 'asc' } },
      },
      untilCanonicalKeys('dimension'),
    ],
    ['named grouping sets over a scalar', namedSets('Pod'), untilCanonicalKeys('dimension')],
    [
      'positional grouping sets over a scalar',
      positionalSets('IsError'),
      untilCanonicalKeys('dimension'),
    ],
    [
      'ROLLUP with grouping()',
      'SELECT ServiceName, Pod, count() AS n, grouping(ServiceName, Pod) AS g FROM spans ' +
        'GROUP BY ROLLUP(ServiceName, Pod) ORDER BY g, ServiceName, Pod',
      untilCanonicalKeys('dimension'),
    ],
  ])('returns the raw rows for %s', async (_, query, intent) => {
    const result = await differential.compare(node(query), CONTEXT);
    expect(result.raw.rows.length).toBeGreaterThan(0);
    expectRead(differential, intent, result);
  });

  it.each<[string, Query | string, RollupIntent]>([
    [
      'a filter on a comparison no dimension stores',
      perService("StatusCode = 'Ok'"),
      readsRaw('dimension'),
    ],
    [
      'a filter by a scalar over a column no dimension stores',
      perService('IsSlow'),
      readsRaw('dimension'),
    ],
    [
      'grouping sets with a key no dimension stores',
      {
        select: [{ as: { set: { grouping: {} } } }, 'ServiceName', 'IsSlow', 'Requests'],
        from: 'spans',
        group_by: { grouping_sets: [['ServiceName'], ['IsSlow']] },
        order_by: { by: { set: 'asc', ServiceName: 'asc', IsSlow: 'asc' } },
      },
      readsRaw('dimension'),
    ],
  ])('reads the raw table for %s', async (_, query, intent) => {
    expectRead(differential, intent, await differential.compare(node(query), CONTEXT));
  });

  // The parser keeps a `WITH CUBE` query as SQL text, whose level the routing does not see, so
  // the compile reads the raw table and lists no rollup at all.
  it('reads the raw table for WITH CUBE', async () => {
    const { routed, raw } = await differential.compare(
      node(
        'SELECT ServiceName, Pod, count() AS n FROM spans GROUP BY ServiceName, Pod WITH CUBE ' +
          'ORDER BY ServiceName, Pod',
      ),
      CONTEXT,
    );
    expect({ uses: routed.uses, rows: routed.rows }).toEqual({ uses: [], rows: raw.rows });
  });
});
