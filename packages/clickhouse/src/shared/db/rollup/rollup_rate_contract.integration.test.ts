import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CounterMeasure } from '@noemata/frames-schema/view/measure/measure.ts';
import { clickhouseDialect as dialect } from '@noemata/clickhouse-sql/dialect.ts';
import { q } from '@noemata/sql/query_node.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';
import { createTestClient } from '../../testing/test_client.ts';
import {
  expectRead,
  readsRaw,
  RollupDifferential,
  routes,
  type RollupIntent,
} from '../../testing/rollup_differential.ts';
import { uniqueTestPrefix } from '../../testing/unique_test_prefix.ts';

const START = Date.UTC(2026, 0, 1);
const CONTEXT = {
  timerange: { start: START, end: START + 120_000 },
  interval: { value: 1, unit: 'minutes' } as const,
  resolution: { interval: { value: 1, unit: 'minutes' } as const },
};

/**
 * Each case declares the rollup on a view whose `Count` counter states the
 * contract of the source samples, installs it, and reads the view: a rate is
 * read from the rollup only when the contract guarantees that the stored
 * states give the raw answer.
 */
describe('rollup rate source contracts (ClickHouse integration)', () => {
  let client: ClickHouseClientLike;
  /**
   * The installed rollup of each counter contract, by the contract's JSON.
   * Each contract reads its own source table, so contracts whose stored states
   * are equal install apart.
   */
  const differentials = new Map<
    string,
    Promise<{ source: string; differential: RollupDifferential }>
  >();

  /** The view of `source` with `counter` as `Count`, and a rollup of `Count` and `DeltaRate`. */
  function files(source: string, counter: CounterMeasure) {
    return {
      '@frames/views/data.frame.json': {
        view: {
          tables: {
            data: {
              timeseries: {
                from: source,
                timestamp: 'Timestamp',
                identity: ['Series'],
                accumulation_start: 'Epoch',
                with: {
                  Count: { counter },
                  Rate: { rate: { of: 'Count' } },
                  Delta: {
                    counter: {
                      value: 'assumeNotNull(Value)',
                      temporality: 'delta' as const,
                      nullable: false,
                      where: "Series != 'gap'",
                    },
                  },
                  DeltaRate: { rate: { of: 'Delta' } },
                },
              },
            },
          },
        },
      },
      '@frames/views/data/acceleration.resources.json': {
        resources: {
          counter: {
            enabled: true,
            rollup: {
              from: 'data',
              dimensions: ['Series', 'Epoch'],
              measures: ['Count', 'DeltaRate'],
              variants: { '1m': { grain: '1m' } },
            },
          },
        },
      },
    };
  }

  /** The rollup that the view with `counter` declares, installed once over its own samples. */
  async function installed(counter: CounterMeasure): Promise<RollupDifferential> {
    const key = JSON.stringify(counter);
    let entry = differentials.get(key);
    if (entry === undefined) {
      entry = samples().then(async (source) => ({
        source,
        differential: await RollupDifferential.create({
          client,
          source,
          frame: 'views/data',
          // Every row is older than the cutover, so the backfill fills the rollup.
          cutoverMs: START + 120_000,
          backfillFromMs: START - 60_000,
          insert: async () => {},
          files: files(source, counter),
        }),
      }));
      differentials.set(key, entry);
    }
    return (await entry).differential;
  }

  /** Creates a source table with the samples of three series. */
  async function samples(): Promise<string> {
    const source = uniqueTestPrefix('rate_contract');
    await client.command({
      query: `CREATE TABLE ${source} (
        Timestamp DateTime64(9, 'UTC'), Epoch DateTime64(9, 'UTC'),
        Series String, Value Nullable(Float64)
      ) ENGINE = MergeTree ORDER BY (Series, Timestamp)`,
    });
    await client.insert({
      table: source,
      format: 'JSONEachRow',
      values: [
        { Series: 'steady', values: [10, 20, 30, 40] },
        { Series: 'drop', values: [10, 20, 5, 15] },
        { Series: 'gap', values: [10, 20, null, 40] },
      ].flatMap(({ Series, values }) =>
        values.map((Value, index) => ({
          Series,
          Value,
          Timestamp: new Date(START + index * 10_000).toISOString(),
          Epoch: new Date(Series === 'gap' ? START : START - 60_000).toISOString(),
        })),
      ),
      clickhouse_settings: { date_time_input_format: 'best_effort' },
    });
    return source;
  }

  beforeAll(() => {
    client = createTestClient();
  });

  afterAll(async () => {
    for (const entry of differentials.values()) {
      const { source, differential } = await entry;
      await differential[Symbol.asyncDispose]();
      await client.command({ query: `DROP TABLE IF EXISTS ${source}` });
    }
    await client.close();
  });

  /**
   * Reads `measure` of the series `series` through the rollup that the view
   * with `counter` declares, asserts `intent`, and returns the raw value.
   */
  async function compare(
    counter: CounterMeasure,
    series: string,
    bucketed: boolean,
    intent: RollupIntent,
    measure = 'Rate',
  ): Promise<unknown> {
    const differential = await installed(counter);
    const query = dialect.parseOrThrow(
      q.uncached,
      `SELECT ${bucketed ? '_time_bucket, ' : ''}${measure} FROM data WHERE Series = '${series}'` +
        (bucketed ? ' GROUP BY _time_bucket ORDER BY _time_bucket' : ''),
    );
    const read = await differential.compare(query, CONTEXT);
    expect(read.raw.rows).toHaveLength(1);
    expectRead(differential, intent, read);
    return read.raw.rows[0]![measure];
  }

  it('discovers nullable states for a counter that does not guarantee non-null samples', async () => {
    const differential = await installed({ value: 'Value', temporality: 'cumulative' });
    expect(differential.installed.map((rollup) => [...rollup.nullableColumns].sort())).toEqual([
      ['Count__first', 'Count__last', 'Count__max', 'Count__min'],
    ]);
  });

  it.each([undefined, true])(
    'reads nullable=%s cumulative counts from raw samples',
    async (nullable) => {
      const counter: CounterMeasure = {
        value: 'Value',
        temporality: 'cumulative',
        ...(nullable === undefined ? {} : { nullable }),
      };
      expect(await compare(counter, 'gap', true, readsRaw(), 'Count')).toBe(20);
      expect(await compare(counter, 'gap', false, readsRaw(), 'Count')).toBe(20);
    },
  );

  it('reads explicitly non-null cumulative counts from the rollup', async () => {
    expect(
      await compare(
        { value: 'Value', temporality: 'cumulative', nullable: false },
        'steady',
        true,
        routes(),
        'Count',
      ),
    ).toBeNull();
  });

  it('reads a bucketed rate of a counter with an unmarked reset from raw samples', async () => {
    expect(
      await compare(
        { value: 'Value', temporality: 'cumulative', nullable: false },
        'drop',
        true,
        readsRaw(),
      ),
    ).toBe(2 / 3);
  });

  it.each([undefined, true])('reads nullable=%s rates from raw samples', async (nullable) => {
    const counter: CounterMeasure = {
      value: 'Value',
      temporality: 'cumulative',
      monotonic: true,
      ...(nullable === undefined ? {} : { nullable }),
    };
    expect(await compare(counter, 'gap', true, readsRaw())).toBe(1 / 3);
    expect(await compare(counter, 'gap', false, readsRaw())).toBe(1);
  });

  it('treats an explicit false monotonic guarantee conservatively', async () => {
    expect(
      await compare(
        { value: 'Value', temporality: 'cumulative', nullable: false, monotonic: false },
        'steady',
        true,
        readsRaw(),
      ),
    ).toBe(1);
  });

  it.each(['cumulative', 'delta'] as const)(
    'reads non-null %s samples of a Nullable physical column from the rollup when declared',
    async (temporality) => {
      expect(
        await compare(
          {
            value: temporality === 'delta' ? 'assumeNotNull(Value)' : 'Value',
            temporality,
            nullable: false,
            ...(temporality === 'delta' ? { where: "Series != 'gap'" } : { monotonic: true }),
          },
          'steady',
          true,
          routes(),
        ),
      ).toBe(temporality === 'cumulative' ? 1 : 3);
    },
  );

  it('reads a delta rate without its non-null guarantee from raw samples', async () => {
    expect(
      await compare(
        { value: 'assumeNotNull(Value)', temporality: 'delta', where: "Series != 'gap'" },
        'steady',
        true,
        readsRaw(),
      ),
    ).toBe(3);
  });
});
