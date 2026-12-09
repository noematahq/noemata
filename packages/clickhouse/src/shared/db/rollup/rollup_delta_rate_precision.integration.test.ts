import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clickhouseDialect as dialect } from '@noemata/clickhouse-sql/dialect.ts';
import { q } from '@noemata/sql/query_node.ts';
import { createTestClient } from '../../testing/test_client.ts';
import {
  expectRead,
  RollupDifferential,
  routes,
  type DifferentialReader,
} from '../../testing/rollup_differential.ts';
import { uniqueTestPrefix } from '../../testing/unique_test_prefix.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';

const START = Date.UTC(2026, 0, 1);
const END = START + 20 * 60_000;
const RESOURCES = '@frames/views/data/acceleration.resources.json#rates';
const CASES = [
  { name: 'large-first', values: [1e18, 1, 1], start: 20, step: 10, rate: 0.1 },
  { name: 'fractional', values: [1e18, 0.1, 0.2], start: 20, step: 10, rate: (0.1 + 0.2) / 20 },
  { name: 'negative-first', values: [-1e18, 1, 1], start: 20, step: 10, rate: 0.1 },
  { name: 'late-series', values: [1e18, 1, 1], start: 380, step: 10, rate: 0.1 },
  { name: 'across-buckets', values: [1e18, 1, 1], start: 20, step: 190, rate: 2 / 380 },
  {
    name: 'overflow-before-exclusion',
    values: [1e308, 1e308, 0],
    start: 20,
    step: 10,
    rate: 5e306,
  },
  {
    name: 'subnormal',
    values: [1e18, 5e-323, 5e-323],
    start: 20,
    step: 10,
    rate: Number.MIN_VALUE,
  },
  { name: 'positive-infinity-first', values: [Infinity, 1, 1], start: 20, step: 10, rate: 0.1 },
  { name: 'negative-infinity-first', values: [-Infinity, 1, 1], start: 20, step: 10, rate: 0.1 },
  { name: 'nan-first', values: [NaN, 1, 1], start: 20, step: 10, rate: 0.1 },
];

/** Delta rates of a 1m rollup and of a 5m cascade over it, each read alone. */
describe('delta rollup rate precision (ClickHouse integration)', () => {
  let client: ClickHouseClientLike;
  let source: string;
  let differential: RollupDifferential;
  /** A routed engine that discovers only the variant of each grain. */
  const variants = new Map<string, DifferentialReader>();

  beforeAll(async () => {
    client = createTestClient();
    source = uniqueTestPrefix('rate_precision');
    await client.command({
      query: `CREATE TABLE ${source} (
        Timestamp DateTime64(9, 'UTC'), Series String, Value Float64
      ) ENGINE = MergeTree ORDER BY (Series, Timestamp)`,
    });
    const rows = (layout: string) =>
      CASES.flatMap((one) =>
        one.values.map((Value, index) => ({
          Series: `${layout}/${one.name}`,
          Timestamp: new Date(START + (one.start + index * one.step) * 1000).toISOString(),
          Value: Number.isFinite(Value)
            ? Value
            : Number.isNaN(Value)
              ? 'nan'
              : Value > 0
                ? 'inf'
                : '-inf',
        })),
      );
    const insert = (values: ReturnType<typeof rows>) =>
      client.insert({
        table: source,
        values,
        format: 'JSONEachRow',
        clickhouse_settings: { date_time_input_format: 'best_effort' },
      });
    differential = await RollupDifferential.create({
      client,
      source,
      frame: 'views/data',
      // The materialized views fill the rollups from every row.
      cutoverMs: 0,
      backfillFromMs: 0,
      created: async (targets) => {
        for (const target of targets) {
          await client.command({ query: `SYSTEM STOP MERGES ${target}` });
        }
      },
      insert: async (phase) => {
        if (phase === 'before') {
          return;
        }
        await insert(rows('single'));
        // The earliest sample arrives last; the target retains three partial rows until merging.
        for (const part of [1, 2, 0]) {
          await insert(rows('split').filter((_row, index) => index % 3 === part));
        }
      },
      files: {
        '@frames/views/data.frame.json': {
          view: {
            tables: {
              data: {
                timeseries: {
                  from: source,
                  timestamp: 'Timestamp',
                  identity: ['Series'],
                  with: {
                    Count: { counter: { value: 'Value', temporality: 'delta', nullable: false } },
                    Rate: { rate: { of: 'Count' } },
                  },
                },
              },
            },
          },
        },
        '@frames/views/data/acceleration.resources.json': {
          resources: {
            rates: {
              enabled: true,
              rollup: {
                from: 'data',
                dimensions: ['Series'],
                measures: ['Rate'],
                variants: { '1m': { grain: '1m' }, '5m': { grain: '5m' } },
              },
            },
          },
        },
      },
    });
    for (const grain of ['1m', '5m']) {
      variants.set(
        grain,
        await differential.routedWith((installed) =>
          installed.filter((rollup) => rollup.owner.declaration === `${RESOURCES}/${grain}`),
        ),
      );
    }
  });

  afterAll(async () => {
    await differential?.[Symbol.asyncDispose]();
    await client.command({ query: `DROP TABLE IF EXISTS ${source}` });
    await client.close();
  });

  for (const merged of [false, true]) {
    describe(merged ? 'after merging' : 'before merging', () => {
      beforeAll(async () => {
        if (merged) {
          for (const rollup of differential.installed) {
            await client.command({ query: `SYSTEM START MERGES ${rollup.table}` });
            await client.command({ query: `OPTIMIZE TABLE ${rollup.table} FINAL` });
          }
        }
      });

      it.each([
        { cascade: false, edges: false },
        { cascade: true, edges: false },
        { cascade: false, edges: true },
        { cascade: true, edges: true },
      ])(
        'preserves small increments with cascade=$cascade, edges=$edges',
        async ({ cascade, edges }) => {
          const result = await differential.compare(
            dialect.parseOrThrow(
              q.uncached,
              'SELECT Series, Rate FROM data GROUP BY Series ORDER BY Series',
            ),
            { timerange: { start: START + (edges ? 17_000 : 0), end: END - (edges ? 23_000 : 0) } },
            variants.get(cascade ? '5m' : '1m')!,
          );
          expect(result.raw.rows).toEqual(
            ['single', 'split']
              .flatMap((layout) =>
                CASES.map((one) => ({ Series: `${layout}/${one.name}`, Rate: one.rate })),
              )
              .sort((a, b) => a.Series.localeCompare(b.Series)),
          );
          expectRead(differential, routes(edges ? 'both' : 'none'), result);
        },
      );
    });
  }
});
