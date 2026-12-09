import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { burnRateDetectionNode } from '@noemata/frames/shared/workflows/detection/detection_node.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import {
  burnRateQuery,
  burnRateStatement,
} from '@noemata/frames/shared/workflows/detection/burn_rate_query.ts';
import {
  burnRateEvaluationWindows,
  burnRateLattice,
} from '@noemata/frames/shared/workflows/detection/burn_rate_lattice.ts';
import { lowerNodeQuery } from '@noemata/frames/shared/testing/node_query_sql.ts';
import { BURN_RATE_VALID_COLUMN } from '@noemata/frames/shared/workflows/detection/burn_rate_columns.ts';
import type { ResolvedDetectionBurnRate } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { q } from '@noemata/sql/query_node.ts';
import { createTestClient } from '../../testing/test_client.ts';
import {
  expectRead,
  RollupDifferential,
  routes,
  routesSomeLevels,
} from '../../testing/rollup_differential.ts';
import { uniqueTestPrefix } from '../../testing/unique_test_prefix.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';

const START = Date.UTC(2026, 0, 1);
const CONTEXT = {
  timerange: { start: START, end: START + 180_000 },
  interval: { value: 1, unit: 'minutes' } as const,
  resolution: { interval: { value: 1, unit: 'minutes' } as const },
};

/** A frame `views/data` over `table` with an SLI of two delta counters, and the rollup files that declare it. */
function files(
  table: string,
  counters: { good: string; total: string },
  rollup: boolean,
  timestamp: string | null = 'Time',
): Record<string, object> {
  return {
    '@frames/views/data.frame.json': {
      view: {
        tables: {
          data: {
            table: {
              from: table,
              ...(timestamp !== null && { timestamp }),
              with: {
                Good: { counter: { value: counters.good, temporality: 'delta', nullable: false } },
                Total: {
                  counter: { value: counters.total, temporality: 'delta', nullable: false },
                },
                Availability: { sli: { good: 'Good', total: 'Total' } },
              },
            },
          },
        },
      },
    },
    ...(rollup && {
      '@frames/views/data/acceleration.resources.json': {
        resources: {
          sli: {
            enabled: true,
            rollup: {
              from: 'data',
              dimensions: ['Host'],
              measures: ['Availability'],
              variants: { '1m': { grain: '1m' } },
            },
          },
        },
      },
    }),
  };
}

/** The burn-rate evaluation of `detection` over its default lattice, lowered for the window ending at `end`. */
function burnRate(detection: ResolvedDetectionBurnRate, timerange: { start: number; end: number }) {
  const lattice = burnRateLattice(detection);
  const windows = burnRateEvaluationWindows(lattice);
  return lowerNodeQuery(
    burnRateQuery(
      burnRateStatement(
        testInterning.cached,
        detection,
        burnRateDetectionNode(testInterning.cached, detection),
        { good: 'Good', total: 'Total' },
        lattice,
        windows,
        null,
      ),
      windows,
    ),
    { timezone: 'UTC', roundTimerange: false, timerange },
    clickhouseDialect,
  );
}

describe.each([
  'Float64',
  'Int128',
  'Int256',
  'Decimal32(0)',
  'Decimal64(2)',
  'Decimal128(2)',
  'Decimal256(2)',
])('SLI rollups (%s)', (type) => {
  let client: ClickHouseClientLike;
  let differential: RollupDifferential;
  const table = uniqueTestPrefix(`sli_events_${type.replace(/\W/g, '_')}`);

  beforeAll(async () => {
    client = createTestClient();
    await client.command({
      query: `CREATE TABLE ${table} (Time DateTime64(3, 'UTC'), Host String, GoodValue ${type}, TotalValue ${type}) ENGINE = MergeTree ORDER BY (Host, Time)`,
    });
    const row = (seconds: number, host: string, good: number, total: number) => ({
      Time: new Date(START + seconds * 1000).toISOString().replace('T', ' ').replace('Z', ''),
      Host: host,
      GoodValue: good,
      TotalValue: total,
    });
    differential = await RollupDifferential.create({
      client,
      source: table,
      frame: 'views/data',
      // The materialized view fills the rollup from every row.
      cutoverMs: 0,
      backfillFromMs: 0,
      insert: async (phase) => {
        if (phase === 'after') {
          await client.insert({
            table,
            format: 'JSONEachRow',
            values: [
              row(10, 'weighted', 9, 10),
              row(70, 'weighted', 1, 100),
              row(130, 'weighted', 5, 5),
              row(70, 'empty', 0, 0),
              row(70, 'invalid', 2, 1),
              row(70, 'negative', -1, 1),
            ],
          });
        }
      },
      files: files(table, { good: 'GoodValue', total: 'TotalValue' }, true),
    });
  });

  afterAll(async () => {
    await differential?.[Symbol.asyncDispose]();
    await client.command({ query: `DROP TABLE IF EXISTS ${table}` });
    await client.close();
  });

  const read = (sql: string, timerange = CONTEXT.timerange) =>
    differential.compare(clickhouseDialect.parseOrThrow(q.uncached, sql), {
      ...CONTEXT,
      timerange,
    });

  it('merges counts before division and preserves NULL for empty or invalid totals', async () => {
    const result = await read('SELECT Host, Availability FROM data GROUP BY Host ORDER BY Host');
    expectRead(differential, routes(), result);
    expect(result.raw.rows).toEqual([
      { Host: 'empty', Availability: null },
      { Host: 'invalid', Availability: null },
      { Host: 'negative', Availability: null },
      { Host: 'weighted', Availability: 15 / 115 },
    ]);
  });

  it('combines raw edges and stored counts at the requested window', async () => {
    const result = await read("SELECT Availability FROM data WHERE Host = 'weighted'", {
      start: START + 15_000,
      end: START + 135_000,
    });
    expectRead(differential, routes('both'), result);
    expect(result.raw.rows).toEqual([{ Availability: 6 / 105 }]);
  });

  it.each(['complete', 'partial'])(
    'evaluates burn-rate windows with %s rollup coverage and raw fallback',
    async (coverage) => {
      // With partial coverage, the longer windows start before the rollup and read raw rows.
      const routed = await differential.routedWith((installed) =>
        installed.map((rollup) => ({
          ...rollup,
          covered: {
            fromMs: coverage === 'complete' ? START - 86_400_000 : START,
            toMs: CONTEXT.timerange.end,
          },
        })),
      );
      const lowered = burnRate(
        {
          from: 'data',
          sli: 'Availability',
          group_by: 'Host',
          where: "Host = 'weighted'",
          objective: 99,
          window: '1d',
        },
        { start: START + 75_000, end: START + 135_000 },
      );
      const result = await differential.compare(lowered.node, lowered.context, routed);
      expectRead(differential, routesSomeLevels(), result);
      expect(result.raw.rows).toMatchObject([
        {
          Host: 'weighted',
          burn_short_1: 0,
          burn_long_1: (99 * 100) / 105,
          budget_remaining: 1 - (100 * 100) / 115,
          [BURN_RATE_VALID_COLUMN]: 1,
        },
      ]);
    },
  );
});

describe('SLI counts beyond Float64 precision', () => {
  let client: ClickHouseClientLike;
  const differentials: RollupDifferential[] = [];

  beforeAll(() => {
    client = createTestClient();
  });

  afterAll(async () => {
    for (const differential of differentials) {
      await differential[Symbol.asyncDispose]();
    }
    await client.close();
  });

  /** The raw reader of a view over `system.one` whose counters read `good` and `total`. */
  async function rawReader(good: string, total: string) {
    const differential = await RollupDifferential.create({
      client,
      source: 'system.one',
      frame: 'views/data',
      cutoverMs: 0,
      backfillFromMs: 0,
      insert: async () => {},
      files: files('system.one', { good, total }, false, null),
    });
    differentials.push(differential);
    return differential.raw;
  }

  it('preserves Decimal count comparisons beyond Float64 precision', async () => {
    const reader = await rawReader(
      "toDecimal128('9007199254740993', 0)",
      "toDecimal128('9007199254740992', 0)",
    );
    const result = await reader.read(
      clickhouseDialect.parseOrThrow(q.uncached, 'SELECT Availability FROM data'),
      {},
    );
    expect(result.rows).toEqual([{ Availability: null }]);
  });

  it.each([
    {
      good: "toUInt64('18446744073709551614')",
      total: "toUInt64('18446744073709551615')",
      bad: '1',
      count: '18446744073709551615',
    },
    {
      good: 'toUInt64(0)',
      total: "toUInt64('18446744073709551615')",
      bad: '18446744073709551615',
      count: '18446744073709551615',
    },
    {
      good: "toDecimal128('9007199254740992', 0)",
      total: "toDecimal128('9007199254740993', 0)",
      bad: '1',
      count: '9007199254740993',
    },
  ])('preserves burn counts for $good / $total', async ({ good, total, bad, count }) => {
    const reader = await rawReader(good, total);
    const lowered = burnRate(
      { from: 'data', sli: 'Availability', objective: 99, window: '1d' },
      CONTEXT.timerange,
    );
    const result = await reader.read(lowered.node, lowered.context);
    expect(result.rows).toMatchObject([
      { value: (Number(bad) * 100) / Number(count), [BURN_RATE_VALID_COLUMN]: 1 },
    ]);
  });
});
