import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DBQueryContext } from '@noemata/frames/shared/db/frame_runtime.ts';
import { structuredQueryToNode } from '@noemata/sql/structured_query_to_node.ts';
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

/** Two delta counters, each over one metric of the table. */
const SCALARS = {
  Commits: { counter: { value: 'Value', where: "MetricName = 'commits'", temporality: 'delta' } },
  Merges: { counter: { value: 'Value', where: "MetricName = 'merges'", temporality: 'delta' } },
} as const;

/** Compares rollups that store `MetricName` with rollups that store measure filters. */
const ROLLUPS: [string, string[]][] = [
  ['with_metric', ['ServiceName', 'MetricName']],
  ['without_metric', ['ServiceName']],
];

/** Input accepted by `structuredQueryToNode`. */
type Query = Parameters<typeof structuredQueryToNode>[0];

const GROUPED: Query = {
  select: ['_time_bucket', 'ServiceName', 'Commits', 'Merges'],
  from: 'metrics',
  group_by: ['_time_bucket', 'ServiceName'],
  order_by: { by: { _time_bucket: 'asc', ServiceName: 'asc' } },
};
const TOTAL: Query = { select: ['Commits', 'Merges'], from: 'metrics' };

describe.each(ROLLUPS)(
  'a narrowed level over the rollup %s (ClickHouse integration)',
  (name, dimensions) => {
    let client: ClickHouseClientLike;
    let source = '';
    let differential: RollupDifferential;

    beforeAll(async () => {
      client = createTestClient();
      source = uniqueTestPrefix('otel_narrowed_source');
      await client.command({
        query: `CREATE TABLE ${source} (
        TimeUnix DateTime64(9, 'UTC'), ServiceName LowCardinality(String),
        MetricName LowCardinality(String), Value Float64
      ) ENGINE = MergeTree ORDER BY (ServiceName, MetricName, TimeUnix)`,
      });
      const rows: Record<string, unknown>[] = [];
      for (let at = WINDOW_START, k = 0; at < WINDOW_END; at += 20_000, k++) {
        // Most rows are heartbeat metrics; commit and merge rows are less common.
        const metric = k % 11 === 0 ? 'commits' : k % 17 === 0 ? 'merges' : 'heartbeat';
        rows.push({
          TimeUnix: new Date(at).toISOString().replace('T', ' ').replace('Z', ''),
          ServiceName: k % 2 === 0 ? 'cart' : 'checkout',
          MetricName: metric,
          Value: 1 + (k % 3),
        });
      }
      differential = await RollupDifferential.create({
        client,
        source,
        frame: 'views/metrics',
        // The materialized view fills the rollup from every row.
        cutoverMs: 0,
        backfillFromMs: 0,
        insert: async (phase) => {
          if (phase === 'after') {
            await client.insert({ table: source, values: rows, format: 'JSONEachRow' });
          }
        },
        files: {
          '@frames/views/metrics.frame.json': {
            view: {
              tables: {
                metrics: { table: { from: source, timestamp: 'TimeUnix', with: SCALARS } },
              },
            },
          },
          '@frames/views/metrics/acceleration.resources.json': {
            resources: {
              [name]: {
                enabled: true,
                rollup: {
                  from: 'metrics',
                  dimensions,
                  measures: ['Commits', 'Merges'],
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
      resolution: { interval: { value: 1, unit: 'minutes' } },
      interval: { value: 1, unit: 'minutes' },
    };
    const EDGES: DBQueryContext = {
      ...CONTEXT,
      timerange: { start: WINDOW_START + 17_000, end: WINDOW_END - 23_000 },
    };

    it('returns the groups the raw table returns for a level that folds rows', async () => {
      const result = await differential.compare(structuredQueryToNode(GROUPED), CONTEXT);
      // Buckets without commit or merge rows are absent from the raw result.
      expect(result.raw.rows.length).toBeGreaterThan(0);
      expect(result.raw.rows.length).toBeLessThan(60);
      expectRead(differential, routes(), result);
      expectRead(
        differential,
        routes('both'),
        await differential.compare(structuredQueryToNode(GROUPED), EDGES),
      );
    });

    it('reads the totals of the measures from either rollup', async () => {
      for (const [context, edges] of [
        [CONTEXT, 'none'],
        [EDGES, 'both'],
      ] as const) {
        expectRead(
          differential,
          routes(edges),
          await differential.compare(structuredQueryToNode(TOTAL), context),
        );
      }
    });

    it('reads an inline call over a counter state for a level that does not fold, and the raw table for one that does', async () => {
      const commits = { commits: "sumIf(Value, MetricName = 'commits')" };
      const total: Query = { select: [{ as: commits }], from: 'metrics' };
      const grouped: Query = {
        select: ['_time_bucket', 'ServiceName', { as: commits }],
        from: 'metrics',
        group_by: ['_time_bucket', 'ServiceName'],
        order_by: { by: { _time_bucket: 'asc', ServiceName: 'asc' } },
      };
      for (const [context, edges] of [
        [CONTEXT, 'none'],
        [EDGES, 'both'],
      ] as const) {
        expectRead(
          differential,
          routes(edges),
          await differential.compare(structuredQueryToNode(total), context),
        );
        // The rollup keeps the rows of commits and merges; the level returns a group for each bucket.
        expectRead(
          differential,
          readsRaw('rollup_filter'),
          await differential.compare(structuredQueryToNode(grouped), context),
        );
      }
    });
  },
);
