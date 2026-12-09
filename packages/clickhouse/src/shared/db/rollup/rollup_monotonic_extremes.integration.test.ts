import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DBQueryContext } from '@noemata/frames/shared/db/frame_runtime.ts';
import { structuredQueryToNode } from '@noemata/sql/structured_query_to_node.ts';
import { createTestClient } from '../../testing/test_client.ts';
import {
  expectRead,
  readsRaw,
  RollupDifferential,
  untilCanonicalKeys,
} from '../../testing/rollup_differential.ts';
import { uniqueTestPrefix } from '../../testing/unique_test_prefix.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';

const MINUTE = 60_000;
const WINDOW_START = Date.UTC(2026, 0, 1, 0, 0, 0);
const WINDOW_END = WINDOW_START + 30 * MINUTE;

/** Stores the first and last timestamps in each rollup bucket. */
const STORED: Record<string, string> = {
  FirstAt: 'min(Timestamp)',
  LastAt: 'max(Timestamp)',
  LastAtOrNull: 'maxOrNull(Timestamp)',
};

/** Aggregate expressions over timestamp conversions. */
const EXTREMES: Record<string, string> = {
  first: 'min(_ts)',
  last: 'max(_ts)',
  lastSeconds: "max(toDateTime(Timestamp, 'UTC'))",
  firstMillis: 'min(toUnixTimestamp64Milli(toDateTime64(Timestamp, 3)))',
  firstHour: "min(toStartOfHour(Timestamp, 'UTC'))",
  lastDay: "max(toDate(Timestamp, 'UTC'))",
  firstError: "minIf(_ts, StatusCode = 'Error')",
  lastUnset: "maxOrNullIf(_ts, StatusCode = 'Unset')",
  lastUnsetMillis: "maxIf(toUnixTimestamp64Milli(Timestamp), StatusCode = 'Unset')",
};

/** Input accepted by `structuredQueryToNode`. */
type Query = Parameters<typeof structuredQueryToNode>[0];

const single = (expression: string): Query => ({
  select: ['ServiceName', { as: { value: expression } }],
  from: 'spans',
  group_by: ['ServiceName'],
  order_by: { by: { ServiceName: 'asc' } },
});
const QUERIES: Record<string, Query> = {
  grouped: {
    select: ['ServiceName', { as: EXTREMES }],
    from: 'spans',
    group_by: ['ServiceName'],
    order_by: { by: { ServiceName: 'asc' } },
  },
  bucketed: {
    select: ['_time_bucket', { as: EXTREMES }],
    from: 'spans',
    group_by: ['_time_bucket'],
    order_by: { by: { _time_bucket: 'asc' } },
  },
  total: { select: [{ as: EXTREMES }], from: 'spans' },
  empty: { select: [{ as: EXTREMES }], from: 'spans', where: "ServiceName = 'none'" },
};

/**
 * Min and max over monotonic conversions of the timestamp, over a rollup that
 * stores the first and last timestamps under `as` names. The rollup stores no
 * state of an extreme over a conversion, so every query reads the raw table;
 * the follow-up reads the stored extremes for a conversion that keeps order.
 */
describe('min and max over conversions of the timestamp (ClickHouse integration)', () => {
  let client: ClickHouseClientLike;
  let source = '';
  let differential: RollupDifferential;

  beforeAll(async () => {
    client = createTestClient();
    source = uniqueTestPrefix('otel_extremes');
    await client.command({
      query: `CREATE TABLE ${source} (
        Timestamp DateTime64(9, 'UTC'), ServiceName LowCardinality(String),
        StatusCode LowCardinality(String), Duration Float64
      ) ENGINE = MergeTree ORDER BY (ServiceName, Timestamp)`,
    });
    const rows: Record<string, unknown>[] = [];
    for (let at = WINDOW_START + 1_234, k = 0; at < WINDOW_END; at += 3_457, k++) {
      const service = ['cart', 'checkout', 'search'][k % 3]!;
      rows.push({
        Timestamp: new Date(at).toISOString().replace('T', ' ').replace('Z', ''),
        ServiceName: service,
        // `Unset` rows occur only in `search`.
        // `Error` rows occur only in `cart` and `search`.
        StatusCode:
          service === 'search' && k % 5 === 0
            ? 'Unset'
            : service !== 'checkout' && k % 7 === 0
              ? 'Error'
              : 'Ok',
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
              spans: {
                table: {
                  from: source,
                  timestamp: 'Timestamp',
                  with: { _ts: "toDateTime64(Timestamp, 3, 'UTC')" },
                },
              },
            },
          },
        },
        '@frames/views/spans/acceleration.resources.json': {
          resources: {
            by_status_seen: {
              enabled: true,
              rollup: {
                from: 'spans',
                dimensions: ['ServiceName', 'StatusCode'],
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

  const compared = (query: Query) => differential.compare(structuredQueryToNode(query), CONTEXT);

  it.each(['grouped', 'bucketed', 'total', 'empty'])(
    'returns the raw rows for the %s query',
    async (name) => {
      const result = await compared(QUERIES[name]!);
      expect(result.raw.rows.length).toBeGreaterThan(0);
      // The rollup stores no state of an extreme over a conversion of the timestamp.
      expectRead(differential, untilCanonicalKeys('measure'), result);
    },
  );

  it('returns the default or NULL for a group no row matches', async () => {
    const result = await compared(QUERIES.grouped!);
    expectRead(differential, untilCanonicalKeys('measure'), result);
    expect(
      result.raw.rows.map(({ ServiceName, firstError, lastUnset, lastUnsetMillis }) => ({
        ServiceName,
        firstError: Number(firstError),
        lastUnset: lastUnset === null ? null : Number(lastUnset),
        lastUnsetMillis: Number(lastUnsetMillis),
      })),
    ).toEqual([
      { ServiceName: 'cart', firstError: 1767225601234, lastUnset: null, lastUnsetMillis: 0 },
      { ServiceName: 'checkout', firstError: 0, lastUnset: null, lastUnsetMillis: 0 },
      {
        ServiceName: 'search',
        firstError: 1767225649632,
        lastUnset: 1767227381589,
        lastUnsetMillis: 1767227381589,
      },
    ]);
  });

  it.each([
    // The stored extremes do not order these values the same way, so canonical keys do not help.
    ['a conversion in the session time zone', 'min(toStartOfHour(Timestamp))'],
    ['arithmetic, which moves the default', 'min(Timestamp + 1)'],
    ['a conversion of another column', "max(toDateTime64(Duration, 3, 'UTC'))"],
  ])('reads the raw table for %s', async (_, expression) => {
    expectRead(differential, readsRaw('measure'), await compared(single(expression)));
  });
});
