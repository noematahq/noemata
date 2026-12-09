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

const MINUTE = 60_000;
const WINDOW_START = Date.UTC(2026, 0, 1, 0, 0, 0);
const WINDOW_END = WINDOW_START + 30 * MINUTE;

/** Input accepted by `structuredQueryToNode`. */
type Query = Parameters<typeof structuredQueryToNode>[0];

/** The calls each query writes, whose states the rollup stores for its rows. */
const CALLS = {
  errors: "countIf(StatusCode = 'Error')",
  errorTime: "sumIf(Duration, StatusCode = 'Error')",
};

/**
 * Queries that write aggregate calls over a rollup that keeps the rows of
 * errors alone, and what each reads: a level whose `WHERE` holds the stored
 * conjunct, or a level without a grouping whose calls read only error rows,
 * reads the rollup; a grouping level returns a group for each service that
 * the rollup keeps no rows of.
 */
const CASES: [string, Query, RollupIntent][] = [
  [
    'a WHERE conjunct',
    {
      select: ['ServiceName', { as: CALLS }],
      from: 'spans',
      where: "StatusCode = 'Error'",
      group_by: ['ServiceName'],
      order_by: { by: { ServiceName: 'asc' } },
    },
    routes(),
  ],
  ['the conditions of the calls of a total', { select: [{ as: CALLS }], from: 'spans' }, routes()],
  [
    'the conditions of the calls of a grouping level',
    {
      select: ['ServiceName', { as: CALLS }],
      from: 'spans',
      group_by: ['ServiceName'],
      order_by: { by: { ServiceName: 'asc' } },
    },
    readsRaw('rollup_filter'),
  ],
  [
    'a call that reads every row',
    { select: [{ as: { requests: 'count()' } }], from: 'spans' },
    readsRaw('rollup_filter'),
  ],
];

describe('inline aggregates over a rollup with a stored where (ClickHouse integration)', () => {
  let client: ClickHouseClientLike;
  let source = '';
  let differential: RollupDifferential;

  beforeAll(async () => {
    client = createTestClient();
    source = uniqueTestPrefix('otel_inline_where');
    await client.command({
      query: `CREATE TABLE ${source} (
        Timestamp DateTime64(9, 'UTC'), ServiceName LowCardinality(String),
        StatusCode LowCardinality(String), Duration Float64
      ) ENGINE = MergeTree ORDER BY (ServiceName, Timestamp)`,
    });
    const rows: Record<string, unknown>[] = [];
    for (let at = WINDOW_START, k = 0; at < WINDOW_END; at += 3_000, k++) {
      const service = ['cart', 'checkout', 'search'][k % 3]!;
      rows.push({
        Timestamp: new Date(at).toISOString().replace('T', ' ').replace('Z', ''),
        ServiceName: service,
        // `search` rows hold no error.
        StatusCode: service !== 'search' && k % 7 === 0 ? 'Error' : 'Ok',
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
          view: { tables: { spans: { table: { from: source, timestamp: 'Timestamp' } } } },
        },
        '@frames/views/spans/acceleration.resources.json': {
          resources: {
            errors: {
              enabled: true,
              rollup: {
                from: 'spans',
                dimensions: ['ServiceName'],
                measures: [{ as: { Errors: CALLS.errors, ErrorTime: CALLS.errorTime } }],
                where: "StatusCode = 'Error'",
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

  it.each(CASES)(
    'holds the stored where by %s, aligned and with edges',
    async (_, query, intent) => {
      for (const context of [CONTEXT, EDGES]) {
        const result = await differential.compare(structuredQueryToNode(query), context);
        expect(result.raw.rows.length).toBeGreaterThan(0);
        const edged: RollupIntent =
          context === EDGES && 'routes' in intent ? routes('both') : intent;
        expectRead(differential, edged, result);
      }
    },
  );
});
