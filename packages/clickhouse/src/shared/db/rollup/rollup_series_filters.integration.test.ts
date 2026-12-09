import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clickhouseDialect as dialect } from '@noemata/clickhouse-sql/dialect.ts';
import { q } from '@noemata/sql/query_node.ts';
import { createTestClient } from '../../testing/test_client.ts';
import { expectRead, readsRaw, RollupDifferential } from '../../testing/rollup_differential.ts';
import { uniqueTestPrefix } from '../../testing/unique_test_prefix.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';

const START = Date.UTC(2026, 0, 1);
const END = START + 180_000;

describe.each([true, false])('rollup filters within a series with epoch=%s', (epoch) => {
  const source = uniqueTestPrefix('series_filters');
  let client: ClickHouseClientLike;
  let differential: RollupDifferential;

  beforeAll(async () => {
    client = createTestClient();
    await client.command({
      query: `CREATE TABLE ${source} (Time DateTime64(3), Epoch DateTime64(3), Series String, State UInt8, Value Float64) ENGINE = MergeTree ORDER BY Time`,
    });
    differential = await RollupDifferential.create({
      client,
      source,
      frame: 'views/data',
      // The materialized view fills the rollup from every row.
      cutoverMs: 0,
      backfillFromMs: 0,
      insert: async (phase) => {
        if (phase === 'after') {
          await client.insert({
            table: source,
            format: 'JSONEachRow',
            values: [10, 20, 30, 40, 70, 80].map((second, index) => ({
              Time: new Date(START + second * 1000).toISOString(),
              Epoch: new Date(START - 60_000).toISOString(),
              Series: 'a',
              State: index % 2,
              Value: second + (second >= 70 ? 30 : 0),
            })),
            clickhouse_settings: { date_time_input_format: 'best_effort' },
          });
        }
      },
      files: {
        '@frames/views/data.frame.json': {
          view: {
            tables: {
              data: {
                timeseries: {
                  from: source,
                  timestamp: 'Time',
                  identity: ['Series'],
                  ...(epoch && { accumulation_start: 'Epoch' }),
                  with: {
                    Selected: 'State = 1',
                    Ticks: {
                      counter: {
                        value: '10.',
                        where: 'Selected',
                        temporality: 'delta',
                        nullable: false,
                      },
                    },
                    Count: {
                      counter: {
                        value: 'Value',
                        where: 'Selected',
                        temporality: 'cumulative',
                        nullable: false,
                        monotonic: true,
                      },
                    },
                    TicksRate: { rate: { of: 'Ticks' } },
                    CountRate: { rate: { of: 'Count' } },
                  },
                },
              },
              // The same samples, with the sample history filtered by the source.
              selected: { timeseries: { from: { extend: 'data' }, where: 'Selected' } },
            },
          },
        },
        '@frames/views/data/acceleration.resources.json': {
          resources: {
            series: {
              enabled: true,
              rollup: {
                from: 'data',
                dimensions: ['Series', 'Epoch', 'State'],
                measures: ['TicksRate', 'CountRate'],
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

  const read = (sql: string, edge: number) =>
    differential.compare(dialect.parseOrThrow(q.uncached, sql), {
      timerange: { start: START + edge, end: END - edge },
      interval: { value: 1, unit: 'minutes' },
      resolution: { interval: { value: 1, unit: 'minutes' } },
    });

  it.each(['TicksRate', 'CountRate', ...(epoch ? [] : ['Count'])])(
    'preserves predecessors for %s with a changing measure filter',
    async (measure) => {
      for (const edge of [0, 5_000]) {
        const result = await read(
          `SELECT _time_bucket, ${measure} FROM data GROUP BY _time_bucket ORDER BY _time_bucket`,
          edge,
        );
        expect(result.raw.rows.map((row) => row[measure])).toEqual(
          measure === 'Count' ? [20, 10] : [1, 1],
        );
        // The counter filter `Selected` changes within a series, so a rollup's sample states lose
        // the predecessor of a filtered sample; the pre-removal test read the raw table here too.
        expectRead(differential, readsRaw('measure'), result);
      }
    },
  );

  it.each([
    { measure: 'TicksRate', value: 1 / 3 },
    { measure: 'CountRate', value: 1.5 },
    ...(epoch ? [] : [{ measure: 'Count', value: 90 }]),
  ])(
    'reads $measure of a table whose source filters its sample history',
    async ({ measure, value }) => {
      for (const edge of [0, 5_000]) {
        const result = await read(`SELECT ${measure} FROM selected`, edge);
        expect(result.raw.rows).toEqual([{ [measure]: value }]);
        // `selected` adds the conjunct `Selected`, which the target derives from the dimension
        // `State`; `State` changes within a series, so the conjunct can remove samples of one.
        expectRead(differential, readsRaw('measure'), result);
      }
    },
  );
});
