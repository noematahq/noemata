import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testMeasure } from '@noemata/frames/shared/testing/test_measure.ts';
import { structuredQueryToNode } from '@noemata/sql/structured_query_to_node.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { renderCompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import { q } from '@noemata/sql/query_node.ts';
import type { ScalarFixture, TableFixture } from '@noemata/frames/shared/testing/view_fixtures.ts';
import type { ParameterizedViewNode } from '@noemata/frames/shared/view/model/parameterized_view_node.ts';
import type { ViewMeasure } from '@noemata/frames-schema/view/measure/measure.ts';
import type { ViewInstanceNode } from '@noemata/frames/shared/view/model/view_instance_node.ts';
import { unroutedInstance } from '@noemata/frames/shared/testing/compile_view.ts';
import { createTestClient } from '../../testing/test_client.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';
import { parameterizedViewOf } from '../../testing/clickhouse_view_fixtures.ts';
import { CLICKHOUSE_COMPILER } from '../../testing/clickhouse_compiler_driver.ts';

/**
 * The `distribution` measure, **executed**, on arithmetic anyone can check by
 * hand. The lowering folds bucket arrays elementwise and then interpolates, and
 * neither step is visible in a string comparison — a padded array or an
 * off-by-one bucket index reads as a plausible number.
 *
 * One cumulative histogram over a 120s window, ladder `[10, 20, 30]` (so four
 * buckets: ≤10, (10,20], (20,30], >30), two series `a` and `b` sampled at 0, 60
 * and 120s. Both start before the window, so nothing is credited as born in it.
 *
 * | series | t=0 (cumulative)  | t=60             | t=120            | window delta   |
 * | ------ | ----------------- | ---------------- | ---------------- | -------------- |
 * | `a`    | `[10, 0,  0,  0]` | `[20, 10, 0, 0]` | `[30, 20, 0, 0]` | `[20, 20, 0, 0]` |
 * | `b`    | `[ 0, 0, 10,  0]` | `[ 0, 0, 20, 0]` | `[ 0, 0, 30, 10]`| `[ 0, 0, 20, 10]` |
 *
 * Summed: `[20, 20, 20, 10]` — 70 observations. That ladder makes every
 * quantile land in a different bucket, and puts p99 in the unbounded overflow.
 */
describe('distribution measure (ClickHouse integration)', () => {
  let client: ClickHouseClientLike;
  let table = '';
  let instance: ViewInstanceNode;

  const WINDOW_START = Date.UTC(2026, 0, 1, 0, 0, 0);
  const WINDOW_END = WINDOW_START + 150_000;
  const at = (seconds: number): string =>
    new Date(WINDOW_START + seconds * 1000).toISOString().replace('T', ' ').replace('Z', '');

  /** The window's summed bucket deltas — what every reading below folds. */
  const OBSERVED = [20, 20, 20, 10];
  const BOUNDS = [10, 20, 30];
  const TOTAL = OBSERVED.reduce((sum, n) => sum + n, 0);

  beforeAll(async () => {
    client = createTestClient();
    table = `otel_metrics_histogram_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    await client.command({
      query: `CREATE TABLE ${table} (
        ServiceName String, MetricName String,
        Attributes Map(String, String), ResourceAttributes Map(String, String),
        TimeUnix DateTime64(9, 'UTC'), StartTimeUnix DateTime64(9, 'UTC'),
        Count UInt64, Sum Float64, Min Float64, Max Float64,
        BucketCounts Array(UInt64), ExplicitBounds Array(Float64)
      ) ENGINE = MergeTree ORDER BY tuple()`,
    });

    const before = at(-3600);
    const point = (args: {
      series: string;
      seconds: number;
      buckets: number[];
      sum: number;
      min: number;
      max: number;
      metric?: string;
      bounds?: number[];
    }) => ({
      ServiceName: 'svc',
      MetricName: args.metric ?? 'latency',
      Attributes: { series: args.series },
      ResourceAttributes: { host: 'h1' },
      TimeUnix: at(args.seconds),
      StartTimeUnix: before,
      Count: args.buckets.reduce((sum, n) => sum + n, 0),
      Sum: args.sum,
      Min: args.min,
      Max: args.max,
      BucketCounts: args.buckets,
      ExplicitBounds: args.bounds ?? BOUNDS,
    });

    await client.insert({
      table,
      values: [
        point({ series: 'a', seconds: 0, buckets: [10, 0, 0, 0], sum: 50, min: 1, max: 9 }),
        point({ series: 'a', seconds: 60, buckets: [20, 10, 0, 0], sum: 250, min: 1, max: 19 }),
        point({ series: 'a', seconds: 120, buckets: [30, 20, 0, 0], sum: 450, min: 1, max: 19 }),
        point({ series: 'b', seconds: 0, buckets: [0, 0, 10, 0], sum: 250, min: 21, max: 29 }),
        point({ series: 'b', seconds: 60, buckets: [0, 0, 20, 0], sum: 500, min: 21, max: 29 }),
        point({ series: 'b', seconds: 120, buckets: [0, 0, 30, 10], sum: 1250, min: 21, max: 99 }),
        // Delta points: the buckets already are the window's counts, so the
        // reading sums them without a lag.
        point({
          series: 'a',
          seconds: 0,
          metric: 'delta',
          buckets: [1, 2, 0, 0],
          sum: 30,
          min: 1,
          max: 19,
        }),
        point({
          series: 'a',
          seconds: 60,
          metric: 'delta',
          buckets: [3, 4, 0, 0],
          sum: 70,
          min: 1,
          max: 19,
        }),
        // One unbounded bucket and no ladder at all — nothing about where the
        // observations fell is recorded, so a quantile cannot be interpolated.
        point({
          series: 'a',
          seconds: 60,
          metric: 'unbounded',
          buckets: [7],
          bounds: [],
          sum: 70,
          min: 1,
          max: 9,
        }),
        // A second metric on a *different* ladder, so a `where` spanning both is
        // the silent-padding hazard rather than a hypothetical.
        point({
          series: 'a',
          seconds: 60,
          metric: 'other',
          buckets: [5, 5],
          bounds: [100],
          sum: 10,
          min: 1,
          max: 2,
        }),
      ],
      format: 'JSONEachRow',
    });

    const distribution: ViewMeasure = {
      distribution: {
        buckets: 'BucketCounts',
        bounds: 'ExplicitBounds',
        sum: 'Sum',
        min: 'Min',
        max: 'Max',
        temporality: 'cumulative',
        where: "MetricName = 'latency'",
      },
    };
    const scalars = new Map<string, ScalarFixture>([
      ['Latency', { title: 'Latency', measure: testMeasure(distribution) }],
      ['P25', { title: 'P25', measure: testMeasure({ quantile: { of: 'Latency', at: 0.25 } }) }],
      ['P50', { title: 'P50', measure: testMeasure({ quantile: { of: 'Latency', at: 0.5 } }) }],
      ['P80', { title: 'P80', measure: testMeasure({ quantile: { of: 'Latency', at: 0.8 } }) }],
      ['P99', { title: 'P99', measure: testMeasure({ quantile: { of: 'Latency', at: 0.99 } }) }],
      [
        'Observations',
        { title: 'Observations', measure: testMeasure({ observations: { of: 'Latency' } }) },
      ],
      ['Mean', { title: 'Mean', measure: testMeasure({ mean: { of: 'Latency' } }) }],
      ['Lowest', { title: 'Lowest', measure: testMeasure({ minimum: { of: 'Latency' } }) }],
      ['Highest', { title: 'Highest', measure: testMeasure({ maximum: { of: 'Latency' } }) }],
      // Spans both ladders on purpose — the reading has to refuse, not pad.
      [
        'Sloppy',
        {
          title: 'Sloppy',
          measure: testMeasure({
            distribution: {
              buckets: 'BucketCounts',
              bounds: 'ExplicitBounds',
              temporality: 'cumulative',
            },
          }),
        },
      ],
      [
        'SloppyP50',
        { title: 'SloppyP50', measure: testMeasure({ quantile: { of: 'Sloppy', at: 0.5 } }) },
      ],
      [
        'Delta',
        {
          title: 'Delta',
          measure: testMeasure({
            distribution: {
              buckets: 'BucketCounts',
              bounds: 'ExplicitBounds',
              sum: 'Sum',
              temporality: 'delta',
              where: "MetricName = 'delta'",
            },
          }),
        },
      ],
      [
        'DeltaCount',
        { title: 'DeltaCount', measure: testMeasure({ observations: { of: 'Delta' } }) },
      ],
      ['DeltaMean', { title: 'DeltaMean', measure: testMeasure({ mean: { of: 'Delta' } }) }],
      [
        'DeltaP50',
        { title: 'DeltaP50', measure: testMeasure({ quantile: { of: 'Delta', at: 0.5 } }) },
      ],
      [
        'Unbounded',
        {
          title: 'Unbounded',
          measure: testMeasure({
            distribution: {
              buckets: 'BucketCounts',
              bounds: 'ExplicitBounds',
              temporality: 'cumulative',
              where: "MetricName = 'unbounded'",
            },
          }),
        },
      ],
      [
        'UnboundedP50',
        { title: 'UnboundedP50', measure: testMeasure({ quantile: { of: 'Unbounded', at: 0.5 } }) },
      ],
      ['Device', { title: 'Device', expression: "Attributes['series']" }],
    ]);
    const binding: TableFixture = {
      table,
      timestamp: q.cached.syntax.expression('TimeUnix'),
      timeseries: {
        identity: [
          q.cached.syntax.expression('ServiceName'),
          q.cached.syntax.expression('ResourceAttributes'),
          q.cached.syntax.expression('MetricName'),
          q.cached.syntax.expression('Attributes'),
        ],
        accumulationStart: q.cached.syntax.expression('StartTimeUnix'),
      },
      scalars,
    };
    const view: ParameterizedViewNode = parameterizedViewOf({ metrics: binding });
    instance = unroutedInstance(view);
  });

  afterAll(async () => {
    if (table) {
      await client.command({ query: `DROP TABLE IF EXISTS ${table}` });
    }
    await client.close();
  });

  async function read<TRow>(body: Parameters<typeof structuredQueryToNode>[0]): Promise<TRow[]> {
    const compiled = renderCompiledQuery(
      CLICKHOUSE_COMPILER.compile(instance, structuredQueryToNode(body), {
        timerange: { start: WINDOW_START, end: WINDOW_END },
      }),
      clickhouseDialect,
    );
    const result = await client.query({
      query: compiled.sql,
      query_params: compiled.parameters,
      format: 'JSONEachRow',
    });
    return (await result.json()) as TRow[];
  }

  /** The quantile the fixture's ladder defines, computed independently. */
  function expectedQuantile(at: number): number {
    const rank = at * TOTAL;
    let cumulative = 0;
    for (let index = 0; index < OBSERVED.length; index += 1) {
      const before = cumulative;
      cumulative += OBSERVED[index];
      if (cumulative < rank) {
        continue;
      }
      // The overflow bucket has no upper edge; the highest bound is the most
      // that can honestly be claimed.
      if (index === OBSERVED.length - 1) {
        return BOUNDS[BOUNDS.length - 1];
      }
      const lower = index === 0 ? 0 : BOUNDS[index - 1];
      const upper = BOUNDS[index];
      return lower + ((upper - lower) * (rank - before)) / OBSERVED[index];
    }
    throw new Error('unreachable: rank exceeds the observations');
  }

  it('folds cumulative buckets into the window it was asked for', async () => {
    const rows = await read<{ n: number }>({
      select: [{ as: { n: 'Observations' } }],
      from: 'metrics',
    });
    // Every series' rise, summed: 40 for `a` and 30 for `b`.
    expect(Number(rows[0].n)).toBe(TOTAL);
  });

  it('interpolates a quantile inside the bucket it lands in', async () => {
    const rows = await read<Record<string, number>>({
      select: [{ as: { p25: 'P25' } }, { as: { p50: 'P50' } }, { as: { p80: 'P80' } }],
      from: 'metrics',
    });
    // p25 → rank 17.5, inside bucket 1 (≤10): 0 + 10 × 17.5/20 = 8.75.
    expect(Number(rows[0].p25)).toBeCloseTo(expectedQuantile(0.25), 9);
    expect(Number(rows[0].p25)).toBeCloseTo(8.75, 9);
    // p50 → rank 35, inside bucket 2 (10,20]: 10 + 10 × 15/20 = 17.5.
    expect(Number(rows[0].p50)).toBeCloseTo(expectedQuantile(0.5), 9);
    expect(Number(rows[0].p50)).toBeCloseTo(17.5, 9);
    // p80 → rank 56, inside bucket 3 (20,30]: 20 + 10 × 16/20 = 28. The three
    // together walk the first bucket, a middle one, and one whose lower edge is
    // a previous bound rather than the ladder's start.
    expect(Number(rows[0].p80)).toBeCloseTo(expectedQuantile(0.8), 9);
    expect(Number(rows[0].p80)).toBeCloseTo(28, 9);
  });

  it('reads the highest bound for a quantile in the unbounded overflow bucket', async () => {
    const rows = await read<{ p99: number }>({ select: [{ as: { p99: 'P99' } }], from: 'metrics' });
    // rank 69.3 falls in the >30 bucket, which has no upper edge.
    expect(Number(rows[0].p99)).toBe(BOUNDS[BOUNDS.length - 1]);
  });

  it('reads mean, min and max off the columns rather than the ladder', async () => {
    const rows = await read<Record<string, number>>({
      select: [
        { as: { mean: 'Mean' } },
        { as: { lowest: 'Lowest' } },
        { as: { highest: 'Highest' } },
      ],
      from: 'metrics',
    });
    // `a` rose 450-50 = 400 over the window, `b` 1250-250 = 1000.
    expect(Number(rows[0].mean)).toBeCloseTo(1400 / TOTAL, 9);
    expect(Number(rows[0].lowest)).toBe(1);
    expect(Number(rows[0].highest)).toBe(99);
  });

  it('holds at any group_by', async () => {
    const rows = await read<{ Device: string; n: number }>({
      select: ['Device', { as: { n: 'Observations' } }],
      from: 'metrics',
      group_by: ['Device'],
      order_by: 'Device',
    });
    expect(rows.map((row) => [row.Device, Number(row.n)])).toEqual([
      ['a', 40],
      ['b', 30],
    ]);
  });

  it('refuses a quantile whose distribution spans two bucket ladders', async () => {
    // `sumForEach` pads rather than refusing, so the summed array would be a
    // 4-bucket ladder with a 2-bucket one added into its head — a plausible
    // number that means nothing. The reading has to be blank instead.
    const rows = await read<{ p50: number | null }>({
      select: [{ as: { p50: 'SloppyP50' } }],
      from: 'metrics',
    });
    expect(rows[0].p50).toBeNull();
  });

  it('sums a delta distribution without differencing it', async () => {
    // Delta buckets are already the window's counts: 1+2 and 3+4 = 10, not the
    // rise between the two points.
    const rows = await read<Record<string, number>>({
      select: [
        { as: { n: 'DeltaCount' } },
        { as: { mean: 'DeltaMean' } },
        { as: { p50: 'DeltaP50' } },
      ],
      from: 'metrics',
    });
    expect(Number(rows[0].n)).toBe(10);
    expect(Number(rows[0].mean)).toBeCloseTo(100 / 10, 9);
    // cum [4, 10, 10, 10], rank 5 → bucket 2 (10,20]: 10 + 10 × 1/6.
    expect(Number(rows[0].p50)).toBeCloseTo(10 + (10 * 1) / 6, 9);
  });

  it('refuses a quantile over a histogram with no bucket ladder', async () => {
    // `bounds[0]` reads the element default (0) rather than erroring, so without
    // the guard an unbounded histogram would report every quantile as 0.
    const rows = await read<{ p50: number | null }>({
      select: [{ as: { p50: 'UnboundedP50' } }],
      from: 'metrics',
    });
    expect(rows[0].p50).toBeNull();
  });

  it('does not expose the distribution itself as a reading', async () => {
    // A distribution is not a number; selecting it is a name that does not
    // resolve, which is what keeps `Latency` from silently meaning one.
    await expect(read({ select: [{ as: { v: 'Latency' } }], from: 'metrics' })).rejects.toThrow();
  });
});
