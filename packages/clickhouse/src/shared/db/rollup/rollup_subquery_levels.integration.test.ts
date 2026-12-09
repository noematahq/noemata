import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { RollupEdges } from '@noemata/db/resources/resource_use.ts';
import type { DBQueryContext } from '@noemata/frames/shared/db/frame_runtime.ts';
import { q } from '@noemata/sql/query_node.ts';
import { createTestClient } from '../../testing/test_client.ts';
import {
  expectRead,
  readsRaw,
  RollupDifferential,
  routes,
  routesSomeLevels,
  untilCanonicalKeys,
  type RollupIntent,
} from '../../testing/rollup_differential.ts';
import { uniqueTestPrefix } from '../../testing/unique_test_prefix.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';

const MINUTE = 60_000;
const WINDOW_START = Date.UTC(2026, 0, 1, 0, 0, 0);
const WINDOW_END = WINDOW_START + 30 * MINUTE;

const SCALARS = {
  Requests: 'count()',
  SlowRequests: 'countIf(Duration > 300)',
  IsSlow: 'Duration > 300',
  FirstSeen: 'min(Timestamp)',
  LastSeen: 'max(Timestamp)',
};

/**
 * A level that reads a projection of the table folds rows only once it is
 * merged with that projection, which this build does not do: the level and
 * its projection read the source table.
 */
const UNMERGED = readsRaw();

/** Subquery statements and what their levels read, by the edges of the window. */
const QUERIES: [string, string, (edges: RollupEdges) => RollupIntent][] = [
  [
    'an aggregate through renamed projected columns',
    'SELECT service AS ServiceName, count() AS n FROM (SELECT ServiceName AS service FROM spans) GROUP BY service ORDER BY ServiceName',
    () => UNMERGED,
  ],
  [
    'a projection with a qualified filter and an output alias',
    "SELECT p.service AS ServiceName, count() AS n FROM (SELECT ServiceName AS service FROM spans) AS p WHERE p.service = 'cart' GROUP BY ServiceName ORDER BY ServiceName",
    () => UNMERGED,
  ],
  [
    'timestamp aggregates over a constant signal projection',
    "SELECT Signal AS Signal, min(_ts), max(_ts) AS last_seen, 1 AS present FROM (SELECT 'traces' AS Signal, Timestamp AS _ts FROM spans) GROUP BY Signal",
    () => UNMERGED,
  ],
  [
    'raw rows when a projection limits its input',
    'SELECT count() AS n FROM (SELECT ServiceName FROM spans LIMIT 1)',
    () => readsRaw(),
  ],
  [
    'raw rows when a projection evaluates a window',
    'SELECT max(n) FROM (SELECT row_number() OVER (ORDER BY Timestamp) AS n FROM spans)',
    () => readsRaw(),
  ],
  [
    'a derived table',
    'SELECT ServiceName, c FROM (SELECT ServiceName, Requests AS c FROM spans GROUP BY ServiceName) WHERE c > 0 ORDER BY ServiceName',
    (edges) => routes(edges),
  ],
  [
    // The derived table reads the inline aggregate `count()`, whose state the rollup stores.
    'a derived table under a window function',
    'SELECT ServiceName, c, max(c) OVER () AS top FROM (SELECT ServiceName, count() AS c FROM spans GROUP BY ServiceName) ORDER BY ServiceName',
    (edges) => routes(edges),
  ],
  [
    'both sides of a join',
    'SELECT a.ServiceName AS Service, a.c, b.s FROM (SELECT ServiceName, Requests AS c FROM spans GROUP BY ServiceName) AS a ' +
      'LEFT JOIN (SELECT ServiceName, SlowRequests AS s FROM spans GROUP BY ServiceName) AS b ON a.ServiceName = b.ServiceName ORDER BY Service',
    (edges) => routes(edges, 2),
  ],
  [
    'a CTE body',
    'WITH per AS (SELECT ServiceName, Requests AS c FROM spans GROUP BY ServiceName) SELECT sum(c) AS total, max(c) AS top FROM per',
    (edges) => routes(edges),
  ],
  [
    // The subquery level reads the stored state of `count()`; the level it filters holds a subquery.
    'an IN subquery and the level it filters',
    'SELECT ServiceName, Requests AS c FROM spans WHERE ServiceName IN (SELECT ServiceName FROM spans GROUP BY ServiceName HAVING count() > 100) GROUP BY ServiceName ORDER BY ServiceName',
    () => routesSomeLevels(),
  ],
  [
    'a level filtered by a subquery over another table',
    'SELECT ServiceName, Requests AS c FROM spans WHERE ServiceName IN (SELECT ServiceName FROM {wanted} WHERE Rank < 2) GROUP BY ServiceName ORDER BY ServiceName',
    () => untilCanonicalKeys(),
  ],
  [
    'no level when the subquery names a table scalar that no dimension stores',
    'SELECT ServiceName, Requests AS c FROM spans WHERE ServiceName IN (SELECT ServiceName FROM {wanted} WHERE IsSlow = 0) GROUP BY ServiceName ORDER BY ServiceName',
    () => readsRaw(),
  ],
  [
    'a scalar subquery and a derived table in one statement',
    'SELECT ServiceName, c, c / (SELECT Requests FROM spans) AS share FROM (SELECT ServiceName, Requests AS c FROM spans GROUP BY ServiceName) ORDER BY ServiceName',
    (edges) => routes(edges, 2),
  ],
  [
    'one arm of a set operation, beside an arm that reads rows',
    "SELECT * FROM (SELECT ServiceName, Requests AS c FROM spans GROUP BY ServiceName UNION ALL SELECT DISTINCT 'rows' AS ServiceName, toUInt64(0) AS c FROM spans WHERE Duration < 0) ORDER BY ServiceName",
    (edges) => routes(edges),
  ],
];

describe('rollup reads from subqueries (ClickHouse integration)', () => {
  let client: ClickHouseClientLike;
  let source = '';
  /** One-row table named `{wanted}` in the statements. */
  let wanted = '';
  let differential: RollupDifferential;

  beforeAll(async () => {
    client = createTestClient();
    source = uniqueTestPrefix('otel_subquery_source');
    await client.command({
      query: `CREATE TABLE ${source} (
        Timestamp DateTime64(9, 'UTC'), ServiceName LowCardinality(String), Duration Float64
      ) ENGINE = MergeTree ORDER BY (ServiceName, Timestamp)`,
    });
    wanted = `${source}_wanted`;
    await client.command({
      query: `CREATE TABLE ${wanted} (ServiceName String, Rank UInt8, IsSlow UInt8)
        ENGINE = MergeTree ORDER BY ServiceName`,
    });
    await client.insert({
      table: wanted,
      values: [{ ServiceName: 'cart', Rank: 1, IsSlow: 0 }],
      format: 'JSONEachRow',
    });
    const rows: Record<string, unknown>[] = [];
    for (let at = WINDOW_START, k = 0; at < WINDOW_END; at += 10_000, k++) {
      rows.push({
        Timestamp: new Date(at).toISOString().replace('T', ' ').replace('Z', ''),
        ServiceName: k % 3 === 0 ? 'cart' : 'checkout',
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
            by_service: {
              enabled: true,
              rollup: {
                from: 'spans',
                dimensions: ['ServiceName'],
                measures: ['Requests', 'SlowRequests', 'FirstSeen', 'LastSeen'],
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
    await client.command({ query: `DROP TABLE IF EXISTS ${wanted}` });
    await client.close();
  });

  const CONTEXT: DBQueryContext = {
    timerange: { start: WINDOW_START, end: WINDOW_END },
    resolution: { interval: { value: 5, unit: 'minutes' } },
    interval: { value: 5, unit: 'minutes' },
  };

  const read = (sql: string, context = CONTEXT) =>
    differential.compare(clickhouseDialect.parseOrThrow(q.uncached, sql), context);

  it.each([
    'SELECT avg(d) AS mean FROM (SELECT Duration AS d FROM spans)',
    'SELECT min(n) FROM (SELECT rand() AS n FROM spans)',
  ])('compiles the raw statement when no rollup can answer %s', async (sql) => {
    const result = await read(sql);
    expect(result.routed.sql).toBe(result.raw.sql);
    expectRead(differential, readsRaw(), result, () => null);
  });

  it('preserves the empty group for a constant projected key', async () => {
    const result = await read(
      "SELECT Signal, count() AS n FROM (SELECT 'traces' AS Signal, ServiceName AS service FROM spans) WHERE service = 'absent' GROUP BY Signal",
    );
    expect(result.raw.rows).toEqual([]);
    expectRead(differential, UNMERGED, result);
  });

  for (const [edgeMs, edges] of [
    [0, 'none'],
    [17_000, 'both'],
  ] as const) {
    it.each(QUERIES)(`returns the raw rows for %s with edges=${edges}`, async (_, sql, intent) => {
      const result = await read(sql.replace('{wanted}', wanted), {
        ...CONTEXT,
        timerange: { start: WINDOW_START + edgeMs, end: WINDOW_END - edgeMs },
      });
      expect(result.raw.rows.length).toBeGreaterThan(0);
      expectRead(differential, intent(edges), result);
    });
  }
});
