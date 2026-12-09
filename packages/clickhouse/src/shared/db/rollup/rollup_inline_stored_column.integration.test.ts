import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { DBQueryContext } from '@noemata/frames/shared/db/frame_runtime.ts';
import { q } from '@noemata/sql/query_node.ts';
import { createTestClient } from '../../testing/test_client.ts';
import { expectRead, RollupDifferential, routes } from '../../testing/rollup_differential.ts';
import { uniqueTestPrefix } from '../../testing/unique_test_prefix.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';

const MINUTE = 60_000;
const WINDOW_START = Date.UTC(2026, 0, 1, 0, 0, 0);
const WINDOW_END = WINDOW_START + 30 * MINUTE;
const ROUTE = "SpanAttributes['http.route']";

/**
 * An inline call over a scalar whose body reads a Map subscript that an
 * installed `column` resource stores. The level's compiled spec reads the
 * stored column, and the call reads the rollup state stored over the
 * subscript.
 */
describe('inline aggregates over a table with a stored column (ClickHouse integration)', () => {
  let client: ClickHouseClientLike;
  let source = '';
  let differential: RollupDifferential;

  beforeAll(async () => {
    client = createTestClient();
    source = uniqueTestPrefix('otel_inline_stored_column');
    await client.command({
      query: `CREATE TABLE ${source} (
        Timestamp DateTime64(9, 'UTC'), ServiceName LowCardinality(String),
        SpanAttributes Map(LowCardinality(String), String),
        __nm_route LowCardinality(String) MATERIALIZED ${ROUTE},
        __nm_lower_route LowCardinality(String) MATERIALIZED lower(${ROUTE})
      ) ENGINE = MergeTree ORDER BY (ServiceName, Timestamp)`,
    });
    const rows: Record<string, unknown>[] = [];
    for (let at = WINDOW_START, k = 0; at < WINDOW_END; at += 3_000, k++) {
      rows.push({
        Timestamp: new Date(at).toISOString().replace('T', ' ').replace('Z', ''),
        ServiceName: ['cart', 'checkout', 'search'][k % 3]!,
        SpanAttributes: { 'http.route': k % 5 === 0 ? '/health' : '/api' },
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
      columns: [
        {
          name: '__nm_route',
          expression: clickhouseDialect.parseExpressionOrThrow(q.uncached, ROUTE),
          type: 'LowCardinality(String)',
          exact: true,
          substitutable: true,
          scoped: null,
          retired: false,
          owner: {
            declaration: '@frames/views/spans/acceleration.resources.json#route',
            frame_id: 'views/spans',
            expression: clickhouseDialect.parseExpressionOrThrow(q.uncached, ROUTE),
          },
          materialized: true,
        },
        {
          name: '__nm_lower_route',
          expression: clickhouseDialect.parseExpressionOrThrow(q.uncached, `lower(${ROUTE})`),
          type: 'LowCardinality(String)',
          exact: true,
          substitutable: true,
          scoped: null,
          retired: false,
          owner: {
            declaration: '@frames/views/spans/acceleration.resources.json#lower_route',
            frame_id: 'views/spans',
            expression: clickhouseDialect.parseExpressionOrThrow(q.uncached, `lower(${ROUTE})`),
          },
          materialized: true,
        },
      ],
      files: {
        '@frames/views/spans.frame.json': {
          view: {
            tables: {
              spans: {
                table: {
                  from: source,
                  timestamp: 'Timestamp',
                  with: { IsHealth: `${ROUTE} = '/health'`, HealthChecks: 'countIf(IsHealth)' },
                },
              },
            },
          },
        },
        '@frames/views/spans/acceleration.resources.json': {
          resources: {
            route: { enabled: true, column: { table: 'spans', expression: ROUTE } },
            lower_route: {
              enabled: true,
              column: { table: 'spans', expression: `lower(${ROUTE})` },
            },
            health: {
              enabled: true,
              rollup: {
                from: 'spans',
                dimensions: ['ServiceName'],
                measures: ['HealthChecks'],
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

  it('reads the stored state for a call over the scalar, aligned and with edges', async () => {
    const sql =
      'SELECT ServiceName, countIf(IsHealth) AS n FROM spans GROUP BY ServiceName ORDER BY ServiceName';
    for (const [context, edges] of [
      [CONTEXT, 'none'],
      [EDGES, 'both'],
    ] as const) {
      const result = await differential.compare(
        clickhouseDialect.parseOrThrow(q.uncached, sql),
        context,
      );
      expect(result.raw.sql).toContain('__nm_route');
      expect(result.raw.rows.length).toBe(3);
      expectRead(differential, routes(edges), result);
    }
  });

  it('executes a grouped level whose item without an alias holds both stored expressions', async () => {
    const lower = `lower(${ROUTE})`;
    const sql = `SELECT ${lower}, count() AS n FROM spans GROUP BY ${lower} ORDER BY ${lower}`;
    const result = await differential.raw.read(
      clickhouseDialect.parseOrThrow(q.uncached, sql),
      CONTEXT,
    );
    expect(result.rows.map((row) => Object.values(row))).toEqual([
      ['/api', 480],
      ['/health', 120],
    ]);
  });

  it('executes a grouped level whose item holds a stored expression over the group key', async () => {
    const sql = `SELECT lower(${ROUTE}) AS l, count() AS n FROM spans GROUP BY ${ROUTE} ORDER BY l`;
    const result = await differential.raw.read(
      clickhouseDialect.parseOrThrow(q.uncached, sql),
      CONTEXT,
    );
    expect(result.sql).toContain('lower(__nm_route) AS l');
    expect(result.rows.map((row) => Object.values(row))).toEqual([
      ['/api', 480],
      ['/health', 120],
    ]);
  });

  it('reads the bucket width and the window with the noemata_queries scalars from log_comment', async () => {
    const frame = JSON.parse(
      readFileSync(
        new URL(
          '../../../../../integrations/noemata/frames/views/clickhouse_cost.frame.json',
          import.meta.url,
        ),
        'utf8',
      ),
    ) as {
      view: {
        tables: {
          noemata_queries: { table: { with: Record<string, { value: { expression: string } }> } };
        };
      };
    };
    const scalars = frame.view.tables.noemata_queries.table.with;
    const read = async (comment: Record<string, unknown>) =>
      (
        await client.query({
          query: `SELECT toUInt32(${scalars.BucketSeconds!.value.expression}) AS bucket, toUInt32(${scalars.WindowSeconds!.value.expression}) AS window FROM (SELECT {comment:String} AS log_comment)`,
          format: 'JSONEachRow',
          query_params: { comment: JSON.stringify(comment) },
        })
      ).json<Record<string, unknown>>();
    expect({
      tagged: await read({ app: 'noemata', bucket_seconds: 300, window_seconds: 1800 }),
      untagged: await read({ app: 'noemata' }),
    }).toEqual({
      tagged: [{ bucket: 300, window: 1800 }],
      untagged: [{ bucket: 0, window: 0 }],
    });
  });
});
