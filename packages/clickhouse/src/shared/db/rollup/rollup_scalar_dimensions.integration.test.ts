import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DBQueryContext } from '@noemata/frames/shared/db/frame_runtime.ts';
import { structuredQueryToNode } from '@noemata/sql/structured_query_to_node.ts';
import { createTestClient } from '../../testing/test_client.ts';
import {
  expectRead,
  readsRaw,
  RollupDifferential,
  routes,
  type RollupIntent,
} from '../../testing/rollup_differential.ts';
import { uniqueTestPrefix } from '../../testing/unique_test_prefix.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';

const DECLARATION = '@frames/views/spans/acceleration.resources.json#by_error/1m';

/** Input accepted by `structuredQueryToNode`. */
type Query = Parameters<typeof structuredQueryToNode>[0];

const MINUTE = 60_000;
/** Query window aligned to 5-minute bucket boundaries. */
const WINDOW_START = Date.UTC(2026, 0, 1, 0, 0, 0);
const WINDOW_END = WINDOW_START + 30 * MINUTE;

const SCALARS = {
  // Shadows the physical column: the rollup must store the lowered value.
  ServiceName: 'lower(ServiceName)',
  IsError: "StatusCode = 'Error'",
  Succeeded: 'NOT IsError',
  Requests: 'count()',
  Errors: 'countIf(IsError)',
};

/** A rollup whose dimensions are view scalars, one of which shadows its physical column. */
describe('rollup scalar dimensions (ClickHouse integration)', () => {
  let client: ClickHouseClientLike;
  let source = '';
  let differential: RollupDifferential;

  beforeAll(async () => {
    client = createTestClient();
    source = uniqueTestPrefix('otel_scalar_dimension_source');
    await client.command({
      query: `CREATE TABLE ${source} (
        Timestamp DateTime64(9, 'UTC'), ServiceName LowCardinality(String),
        StatusCode LowCardinality(String), Duration Float64
      ) ENGINE = MergeTree ORDER BY (ServiceName, Timestamp)`,
    });
    const services = ['Cart', 'cart', 'CHECKOUT', 'checkout'];
    const rows: Record<string, unknown>[] = [];
    for (let at = WINDOW_START, k = 0; at < WINDOW_END; at += 10_000, k++) {
      rows.push({
        Timestamp: new Date(at).toISOString().replace('T', ' ').replace('Z', ''),
        ServiceName: services[k % services.length],
        StatusCode: k % 5 === 0 ? 'Error' : 'Ok',
        Duration: (k * 37) % 400,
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
            by_error: {
              enabled: true,
              rollup: {
                from: 'spans',
                dimensions: ['ServiceName', 'IsError'],
                measures: ['Requests', 'Errors'],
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

  /** `measures` per group of `groupBy`, over the rows where `where` holds. */
  const grouped = (groupBy: string[], measures: string[], where?: string): Query => ({
    select: [...groupBy, ...measures],
    from: 'spans',
    ...(where === undefined ? {} : { where }),
    group_by: groupBy,
    order_by: { by: Object.fromEntries(groupBy.map((name) => [name, 'asc' as const])) },
  });

  it('stores the scalar values, with non-string dimensions without LowCardinality', async () => {
    const target = differential.target(DECLARATION);
    const [columns, services] = await Promise.all([
      client
        .query({ query: `DESCRIBE TABLE ${target}`, format: 'JSONEachRow' })
        .then((result) => result.json<{ name: string; type: string }>()),
      client
        .query({
          query: `SELECT groupUniqArray(ServiceName) AS names FROM ${target}`,
          format: 'JSONEachRow',
        })
        .then((result) => result.json<{ names: string[] }>()),
    ]);
    expect({
      IsError: columns.find((column) => column.name === 'IsError')?.type,
      services: [...services[0]!.names].sort(),
    }).toEqual({ IsError: 'UInt8', services: ['cart', 'checkout'] });
  });

  it.each<[string, Query, (edges: 'none' | 'both') => RollupIntent]>([
    ['a group by the shadowing scalar', grouped(['ServiceName'], ['Requests', 'Errors']), routes],
    ['a group by a scalar dimension', grouped(['IsError'], ['Requests']), routes],
    ['a filter by a scalar dimension', grouped(['ServiceName'], ['Requests'], 'IsError'), routes],
    [
      // `StatusCode` is no dimension; the filter reads `IsError`, whose definition key it has.
      'a filter by the definition of a scalar dimension',
      grouped(['ServiceName'], ['Requests'], "StatusCode = 'Error'"),
      routes,
    ],
    [
      // `Succeeded` is no dimension; the target derives it from the dimension `IsError`.
      'a group by a scalar over a scalar dimension',
      grouped(['Succeeded'], ['Requests']),
      routes,
    ],
    [
      'a filter by a scalar over a scalar dimension',
      grouped(['ServiceName'], ['Requests'], 'Succeeded'),
      routes,
    ],
  ])('returns the raw rows for %s', async (_, query, intent) => {
    for (const [context, edges] of [
      [CONTEXT, 'none'],
      [
        { ...CONTEXT, timerange: { start: WINDOW_START + 17_000, end: WINDOW_END - 23_000 } },
        'both',
      ],
    ] as const) {
      const result = await differential.compare(structuredQueryToNode(query), context);
      expect(result.raw.rows.length).toBeGreaterThan(1);
      expectRead(differential, intent(edges), result);
    }
  });

  it('reads the raw table for a column no dimension stores', async () => {
    const result = await differential.compare(
      structuredQueryToNode(grouped(['StatusCode'], ['Requests'])),
      CONTEXT,
    );
    expectRead(differential, readsRaw('dimension'), result);
  });
});
