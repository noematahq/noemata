import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { DBQueryContext } from '@noemata/frames/shared/db/frame_runtime.ts';
import { q } from '@noemata/sql/query_node.ts';
import { createTestClient } from '../../testing/test_client.ts';
import {
  expectRead,
  readsRaw,
  RollupDifferential,
  routes,
} from '../../testing/rollup_differential.ts';
import { uniqueTestPrefix } from '../../testing/unique_test_prefix.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';

const START = Date.UTC(2026, 0, 1);
const MINUTE = 60_000;
const END = START + 30 * MINUTE;
const DECLARATION = '@frames/views/data/acceleration.resources.json#rates/1m';

const SCALARS = {
  Bytes: {
    counter: {
      value: 'Value',
      where: "Metric = 'bytes'",
      temporality: 'cumulative',
      nullable: false,
      monotonic: true,
    },
  },
  Ticks: {
    counter: { value: 'Value', where: "Metric = 'ticks'", temporality: 'delta', nullable: false },
  },
  Other: {
    counter: { value: 'Value', where: "Metric = 'other'", temporality: 'delta', nullable: false },
  },
  BytesRate: { rate: { of: 'Bytes' } },
  TicksRate: { rate: { of: 'Ticks' } },
  OtherRate: { rate: { of: 'Other' } },
  Huge: {
    counter: {
      value: 'HugeValue',
      where: "Metric = 'ticks'",
      temporality: 'delta',
      nullable: false,
    },
  },
  HugeRate: { rate: { of: 'Huge' } },
} as const;

function timestamp(ms: number): string {
  return new Date(ms).toISOString();
}

/** Irregular series, an epoch reset, a short-lived series, and a singleton. */
function samples(): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  for (const [series, from, until, step] of [
    ['steady', -MINUTE, 31 * MINUTE, 10_000],
    ['short', 4 * MINUTE, 7 * MINUTE, 17_000],
    ['sparse', 2 * MINUTE, 26 * MINUTE, 73_000],
    ['single', 2 * MINUTE, 2 * MINUTE + 1, 10_000],
  ] as const) {
    for (let at = from + 123, n = 0; at < until + 123; at += step, n++) {
      const reset = series === 'steady' && at >= 13 * MINUTE + 4_000;
      const epoch = reset ? START + 13 * MINUTE + 4_000 : START + from - MINUTE;
      for (const metric of ['bytes', 'ticks', 'other']) {
        rows.push({
          Timestamp: timestamp(START + at),
          Service: 'app',
          Series: series,
          Metric: metric,
          Epoch: timestamp(epoch),
          State: n % 2,
          HugeValue: '18446744073709551600',
          Value:
            metric === 'bytes'
              ? (START + at - epoch) / 1000
              : ((n % 7) + 1) * (metric === 'other' ? 3 : 1),
        });
      }
    }
  }
  return rows;
}

/** `rows` with each number rounded to 10 significant digits, which merged float states keep. */
function rounded(rows: Record<string, unknown>[]) {
  return rows.map((row) =>
    Object.fromEntries(
      Object.entries(row).map(([key, value]) => [
        key,
        typeof value === 'number' ? Number(value.toPrecision(10)) : value,
      ]),
    ),
  );
}

describe('rollup counter rates (ClickHouse integration)', () => {
  let client: ClickHouseClientLike;
  let source = '';
  let differential: RollupDifferential;
  let target = '';

  beforeAll(async () => {
    client = createTestClient();
    source = uniqueTestPrefix('rate_samples');
    await client.command({
      query: `CREATE TABLE ${source} (
      Timestamp DateTime64(9, 'UTC'), Service String, Series String, Metric String,
      Epoch DateTime64(9, 'UTC'), Value Float64, State UInt8, HugeValue UInt64
    ) ENGINE = MergeTree ORDER BY (Service, Series, Metric, Timestamp)`,
    });
    const rows = samples();
    differential = await RollupDifferential.create({
      client,
      source,
      frame: 'views/data',
      // The materialized view fills the rollup from every row.
      cutoverMs: 0,
      backfillFromMs: 0,
      created: async (targets) => {
        for (const created of targets) {
          await client.command({ query: `SYSTEM STOP MERGES ${created}` });
        }
      },
      insert: async (phase) => {
        if (phase === 'before') {
          return;
        }
        // Interleaved inserts leave overlapping sample spans in each stored bucket.
        for (const partition of [0, 2, 1]) {
          await client.insert({
            table: source,
            values: rows.filter((_row, index) => Math.floor(index / 3) % 3 === partition),
            format: 'JSONEachRow',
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
                  timestamp: 'Timestamp',
                  identity: ['Service', 'Series', 'Metric'],
                  accumulation_start: 'Epoch',
                  with: SCALARS,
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
                dimensions: ['Service', 'Series', 'Metric', 'Epoch', 'State'],
                // The cumulative rate is read from its counter's states.
                measures: ['Bytes', 'TicksRate', 'OtherRate', 'HugeRate'],
                variants: { '1m': { grain: '1m' } },
              },
            },
          },
        },
      },
    });
    target = differential.target(DECLARATION);
  });

  afterAll(async () => {
    await differential?.[Symbol.asyncDispose]();
    await client.command({ query: `DROP TABLE IF EXISTS ${source}` });
    await client.close();
  });

  const read = (sql: string, context: DBQueryContext) =>
    differential.compare(clickhouseDialect.parseOrThrow(q.uncached, sql), context);

  for (const merged of [false, true]) {
    describe(merged ? 'after merging' : 'before merging', () => {
      beforeAll(async () => {
        if (merged) {
          await client.command({ query: `SYSTEM START MERGES ${target}` });
          await client.command({ query: `OPTIMIZE TABLE ${target} FINAL` });
        }
      });

      it.each([
        { width: 1, edges: false },
        { width: 5, edges: false },
        { width: 60, edges: false },
        { width: 1, edges: true },
        { width: 5, edges: true },
        { width: 60, edges: true },
      ])('preserves rates at $width minutes with edges=$edges', async ({ width, edges }) => {
        const context: DBQueryContext = {
          timerange: { start: START + (edges ? 17_000 : 0), end: END - (edges ? 23_000 : 0) },
          resolution: { interval: { value: width, unit: 'minutes' } },
          interval: { value: width, unit: 'minutes' },
        };
        for (const group of [
          'Service',
          'Service, Series',
          '_time_bucket, Service',
          '_time_bucket, Service, Series',
        ]) {
          const sql = `SELECT ${group}, BytesRate, TicksRate, OtherRate, HugeRate FROM data GROUP BY ${group} ORDER BY ${group}`;
          expectRead(
            differential,
            routes(edges ? 'both' : 'none'),
            await read(sql, context),
            rounded,
          );
        }
      });

      it('preserves an empty rate result', async () => {
        const result = await read(
          "SELECT BytesRate, TicksRate FROM data WHERE Service = 'absent'",
          {
            timerange: { start: START, end: END },
          },
        );
        expectRead(differential, routes(), result, rounded);
      });

      it.each([
        { measure: 'BytesRate', other: 'Ticks__' },
        { measure: 'TicksRate', other: 'Bytes__' },
      ])(
        'keeps only the series dependencies of $measure at partial edges',
        async ({ measure, other }) => {
          const result = await read(`SELECT ${measure} FROM data`, {
            timerange: { start: START + 17_000, end: END - 23_000 },
          });
          expectRead(differential, routes('both'), result, rounded);
          const projection = result.routed.sql
            .split(` FROM ${target}`)[0]!
            .split('SELECT ')
            .at(-1)!;
          expect({
            bucket: projection.includes('_bucket'),
            state: projection.includes('State'),
            other: projection.includes(other),
          }).toEqual({ bucket: true, state: false, other: false });
        },
      );

      it.each([
        'SELECT State, BytesRate FROM data GROUP BY State ORDER BY State',
        'SELECT State, BytesRate FROM data GROUP BY 1 ORDER BY State',
        'SELECT State, TicksRate FROM data GROUP BY State ORDER BY State',
        'SELECT BytesRate, TicksRate FROM data WHERE State = 0',
        'SELECT BytesRate FROM data WHERE _time_bucket >= fromUnixTimestamp64Milli(_time_start) + INTERVAL 5 MINUTE',
      ])('reads raw samples when the query splits a series: %s', async (sql) => {
        const result = await read(sql, {
          timerange: { start: START, end: END },
          resolution: { interval: { value: 5, unit: 'minutes' } },
          interval: { value: 5, unit: 'minutes' },
        });
        // A rate within a series needs every sample of the series; the refusal names the requirement.
        expectRead(differential, readsRaw(), result, rounded);
      });
    });
  }
});
