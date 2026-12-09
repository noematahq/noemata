import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { DBQueryContext } from '@noemata/frames/shared/db/frame_runtime.ts';
import { structuredQueryToNode } from '@noemata/sql/structured_query_to_node.ts';
import type { QueryNode } from '@noemata/sql/query_node.ts';
import { createTestClient } from '../../testing/test_client.ts';
import {
  expectRead,
  readsRaw,
  RollupDifferential,
  routes,
  type DifferentialReader,
  type RollupComparison,
} from '../../testing/rollup_differential.ts';
import { uniqueTestPrefix } from '../../testing/unique_test_prefix.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';

const MINUTE = 60_000;
const WINDOW_START = Date.UTC(2026, 0, 1, 0, 0, 0);
const WINDOW_END = WINDOW_START + 30 * MINUTE;
const CUTOVER = WINDOW_START + 15 * MINUTE;
const CONTEXT: DBQueryContext = {
  timerange: { start: WINDOW_START, end: WINDOW_END },
  resolution: { interval: { value: 5, unit: 'minutes' } },
  interval: { value: 5, unit: 'minutes' },
};

function timestamp(ms: number): string {
  return new Date(ms).toISOString().replace('T', ' ').replace('Z', '');
}

/**
 * A rollup that a resources file of the route `services/checkout` declares,
 * on the frame pattern `services/{ServiceName}`. The route param scopes every
 * view table by `ServiceName`, so the offer reads the relation bound to
 * `checkout`, and the rollup keeps the rows of `checkout`.
 *
 * A level of the `checkout` page reads the relation of the same pattern bound
 * to the same value. Matching compares scalar node identity and the stored
 * `where` with the level's conjuncts by structural key, so the level reads the
 * rollup when the scope conjunct of its instance has the structural key of the
 * stored `where`. A level of the `cart` page has a scope conjunct of another
 * value and must read raw rows: a rollup read would return the `checkout` rows.
 */
describe('a rollup declared by a route of a frame with route params (ClickHouse integration)', () => {
  let client: ClickHouseClientLike;
  let source = '';
  let differential: RollupDifferential;
  /** The engines over the `cart` page of the same frame pattern. */
  let cart: { routed: DifferentialReader; raw: DifferentialReader };

  beforeAll(async () => {
    client = createTestClient();
    source = uniqueTestPrefix('otel_param_source');
    await client.command({
      query: `CREATE TABLE ${source} (
        Timestamp DateTime64(9, 'UTC'), ServiceName LowCardinality(String)
      ) ENGINE = MergeTree ORDER BY (ServiceName, Timestamp)`,
    });
    const rows = ['checkout', 'cart'].flatMap((service, s) =>
      Array.from({ length: 180 }, (_, i) => ({
        Timestamp: timestamp(WINDOW_START + i * 10_000 + s * 1_000),
        ServiceName: service,
      })),
    );
    differential = await RollupDifferential.create({
      client,
      source,
      frame: 'services/checkout',
      cutoverMs: CUTOVER,
      backfillFromMs: WINDOW_START - MINUTE,
      insert: async (phase) => {
        await client.insert({
          table: source,
          values: rows.filter((row) =>
            phase === 'before'
              ? row.Timestamp < timestamp(CUTOVER)
              : row.Timestamp >= timestamp(CUTOVER),
          ),
          format: 'JSONEachRow',
        });
      },
      files: {
        '@frames/services/{ServiceName}/index.frame.json': {
          view: {
            tables: {
              spans: {
                table: { from: source, timestamp: 'Timestamp', with: { Requests: 'count()' } },
              },
            },
          },
        },
        '@frames/services/checkout/acceleration.resources.json': {
          resources: {
            checkout: {
              enabled: true,
              rollup: {
                from: 'spans',
                dimensions: ['ServiceName'],
                measures: ['Requests'],
                variants: { '1m': { grain: '1m' } },
              },
            },
          },
        },
      },
    });
    cart = await differential.readersAt('services/cart');
  });

  afterAll(async () => {
    await differential?.[Symbol.asyncDispose]();
    await client.command({ query: `DROP TABLE IF EXISTS ${source}` });
    await client.close();
  });

  const REQUESTS = structuredQueryToNode({
    select: ['_time_bucket', 'Requests'],
    from: 'spans',
    group_by: ['_time_bucket'],
    order_by: { by: { _time_bucket: 'asc' } },
  });

  /** Reads `query` through the engines of the `cart` page. */
  const readCart = async (query: QueryNode, context = CONTEXT): Promise<RollupComparison> => {
    const [routed, raw] = await Promise.all([
      cart.routed.read(query, context),
      cart.raw.read(query, context),
    ]);
    return { routed, raw };
  };

  it('reads the rollup on the page of the route that declares it', async () => {
    const shape = differential.shapes.get(
      '@frames/services/checkout/acceleration.resources.json#checkout/1m',
    )!;
    // The rollup keeps the rows of the route's value.
    expect(clickhouseDialect.render(shape.rowWhere!).sql).toContain("'checkout'");
    const result = await differential.compare(REQUESTS, CONTEXT);
    expect(result.raw.rows.map((row) => Number(row.Requests))).toEqual([30, 30, 30, 30, 30, 30]);
    expectRead(differential, routes(), result);
  });

  it('reads raw rows on the page of another route of the same frame pattern', async () => {
    const result = await readCart(REQUESTS);
    expect(result.raw.rows.map((row) => Number(row.Requests))).toEqual([30, 30, 30, 30, 30, 30]);
    // The rollup keeps the rows where `ServiceName` is `checkout`; the level filters by `cart`.
    expectRead(differential, readsRaw('rollup_filter'), result);
  });

  it('reads the rollup for a level that reads placeholders as constants', async () => {
    // The placeholders are values, which the level reads beside the names `Requests` and `ServiceName`.
    const scaled = structuredQueryToNode({
      select: [
        '_time_bucket',
        {
          as: { Requests: 'Requests * length({Suffix:String}) + length({ServiceName:String})' },
        },
      ],
      from: 'spans',
      where: "ServiceName = {ServiceName:String} AND {Suffix:String} != ''",
      group_by: ['_time_bucket'],
      order_by: { by: { _time_bucket: 'asc' } },
    });
    const result = await differential.compare(scaled, { ...CONTEXT, values: { Suffix: 'ab' } });
    expect(result.raw.rows.map((row) => Number(row.Requests))).toEqual([68, 68, 68, 68, 68, 68]);
    expectRead(differential, routes(), result);
  });
});
