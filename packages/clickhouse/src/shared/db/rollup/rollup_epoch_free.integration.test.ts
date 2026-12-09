import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clickhouseDialect as dialect } from '@noemata/clickhouse-sql/dialect.ts';
import { q } from '@noemata/sql/query_node.ts';
import { createTestClient } from '../../testing/test_client.ts';
import {
  expectRead,
  readsRaw,
  RollupDifferential,
  routes,
  type DifferentialReader,
  type RollupIntent,
} from '../../testing/rollup_differential.ts';
import { uniqueTestPrefix } from '../../testing/unique_test_prefix.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';

const START = Date.UTC(2026, 0, 1);
const RESOURCES = '@frames/views/metrics/acceleration.resources.json#rates';

/** Counters of series without an accumulation start, in a 1m rollup and a 5m cascade over it. */
describe('epoch-free counters and rates (ClickHouse integration)', () => {
  const source = uniqueTestPrefix('epoch_free');
  let client: ClickHouseClientLike;
  let differential: RollupDifferential;
  /** A routed engine that discovers only the variant of each grain. */
  const variants = new Map<string, DifferentialReader>();

  beforeAll(async () => {
    client = createTestClient();
    await client.command({
      query: `CREATE TABLE ${source} (Series String, Time DateTime64(9, 'UTC'), Value Float64) ENGINE=MergeTree ORDER BY (Series, Time)`,
    });
    const times = [0, 15, 45, 75, 135, 315, 345, 555, 1115];
    differential = await RollupDifferential.create({
      client,
      source,
      frame: 'views/metrics',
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
        for (const parity of [1, 0]) {
          await client.insert({
            table: source,
            format: 'JSONEachRow',
            values: times
              .filter((_, i) => i % 2 === parity)
              .flatMap((second) =>
                ['a', 'b'].map((Series) => ({
                  Series,
                  Time: new Date(START + (second + (Series === 'b' ? 5 : 0)) * 1000).toISOString(),
                  Value: Series === 'a' ? 100 + second : 1000 + 2 * second,
                })),
              ),
            clickhouse_settings: { date_time_input_format: 'best_effort' },
          });
        }
        await client.insert({
          table: source,
          format: 'JSONEachRow',
          values: [
            { Series: 'singleton', Time: new Date(START + 90_000).toISOString(), Value: 12345 },
          ],
          clickhouse_settings: { date_time_input_format: 'best_effort' },
        });
      },
      files: {
        '@frames/views/metrics.frame.json': {
          view: {
            tables: {
              metrics: {
                timeseries: {
                  from: source,
                  timestamp: 'Time',
                  identity: ['Series'],
                  with: {
                    Count: {
                      counter: {
                        value: 'Value',
                        temporality: 'cumulative',
                        nullable: false,
                        monotonic: true,
                      },
                    },
                    Rate: { rate: { of: 'Count' } },
                  },
                },
              },
            },
          },
        },
        '@frames/views/metrics/acceleration.resources.json': {
          resources: {
            rates: {
              enabled: true,
              rollup: {
                from: 'metrics',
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

  /** Reads `sql` through the variant of `grain` between `start` and `end` seconds, asserting `intent`. */
  async function compare(
    grain: string,
    start: number,
    end: number,
    sql: string,
    intent: RollupIntent,
  ) {
    const result = await differential.compare(
      dialect.parseOrThrow(q.uncached, sql),
      {
        timerange: { start: START + start * 1000, end: START + end * 1000 },
        interval: { value: 5, unit: 'minutes' },
        resolution: { interval: { value: 5, unit: 'minutes' } },
      },
      variants.get(grain)!,
    );
    expectRead(differential, intent, result);
    return result.raw.rows;
  }

  it.each([false, true])('preserves counts and rates with merged=%s', async (merged) => {
    if (merged) {
      for (const rollup of differential.installed) {
        await client.command({ query: `SYSTEM START MERGES ${rollup.table}` });
        await client.command({ query: `OPTIMIZE TABLE ${rollup.table} FINAL` });
      }
    }
    for (const grain of ['1m', '5m']) {
      expect(await compare(grain, 0, 1200, 'SELECT Count, Rate FROM metrics', routes())).toEqual([
        { Count: 3345, Rate: 3 },
      ]);
      expect(
        await compare(grain, 17, 1177, 'SELECT Count, Rate FROM metrics', routes('both')),
      ).toEqual([{ Count: 3270, Rate: 3 }]);
      await compare(
        grain,
        0,
        600,
        'SELECT Series, _time_bucket, Count, Rate FROM metrics GROUP BY Series, _time_bucket ORDER BY Series, _time_bucket',
        routes(),
      );
      expect(
        await compare(
          grain,
          0,
          1200,
          "SELECT Count, Rate FROM metrics WHERE Series = 'singleton'",
          routes(),
        ),
      ).toEqual([{ Count: 0, Rate: 0 }]);
    }
  });

  it('keeps filters that remove predecessor samples on raw rows', async () => {
    for (const name of ['Count', 'Rate']) {
      // `Value` is no dimension.
      await compare(
        '1m',
        0,
        1200,
        `SELECT ${name} FROM metrics WHERE Value > 150`,
        readsRaw('dimension'),
      );
    }
  });
});
