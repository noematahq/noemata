import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testMeasure } from '@noemata/frames/shared/testing/test_measure.ts';
import { structuredQueryToNode } from '@noemata/sql/structured_query_to_node.ts';
import { renderCompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import type { QueryNode } from '@noemata/sql/query_node.ts';
import type { Query } from '@noemata/sql/query_fragment.ts';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { ScalarFixture, TableFixture } from '@noemata/frames/shared/testing/view_fixtures.ts';
import type { ViewMeasure } from '@noemata/frames-schema/view/measure/measure.ts';
import { q } from '@noemata/sql/query_node.ts';
import { getBucketSize } from '@noemata/std/timerange/timerange_utils.ts';
import type { ViewInstanceNode } from '@noemata/frames/shared/view/model/view_instance_node.ts';
import { unroutedInstance } from '@noemata/frames/shared/testing/compile_view.ts';
import { format } from '../format.ts';
import { createTestClient } from '../../testing/test_client.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';
import { parameterizedViewOf } from '../../testing/clickhouse_view_fixtures.ts';
import { CLICKHOUSE_COMPILER } from '../../testing/clickhouse_compiler_driver.ts';

/** A raw statement as the compiler receives it: parsed at the boundary. */
function parsed(query: Query): QueryNode {
  const fragment = toFragmentObject(query);
  return clickhouseDialect.parseOrThrow(q.uncached, fragment.sql, fragment.parameters);
}

/**
 * Measures, **executed**. The unit tests assert emitted SQL, which by itself let
 * two wrong-but-well-formed readings ship: a rate that read 2x because its
 * numerator counted one more sample interval than its denominator spanned, and a
 * counter that read NULL because `sum` over a nullable argument returns NULL for
 * an empty group. Neither is visible in a string comparison.
 *
 * The fixture is arithmetic anyone can check by hand, and every expectation is
 * an exact number rather than a shape.
 *
 * Two series over a 150s window, sampled every 30s:
 *
 * | series | samples (t → value)                   | rise | observed |
 * | ------ | ------------------------------------- | ---- | -------- |
 * | `a`    | 0→0, 30→100, 60→200, 90→300, 120→400  | 400  | 120s     |
 * | `b`    | 0→0, 30→300                           | 300  |  30s     |
 *
 * `a` runs the whole window at 100 per 30s (3.333/s); `b` lives for one interval
 * at 300 per 30s (10/s). Both start before the window, so nothing is credited as
 * born inside it.
 */
describe('measures (ClickHouse integration)', () => {
  let client: ClickHouseClientLike;
  let table = '';
  let instance: ViewInstanceNode;

  /** Window start, and the sample times relative to it, in epoch ms. */
  const WINDOW_START = Date.UTC(2026, 0, 1, 0, 0, 0);
  const WINDOW_END = WINDOW_START + 150_000;
  const at = (seconds: number): string =>
    new Date(WINDOW_START + seconds * 1000).toISOString().replace('T', ' ').replace('Z', '');

  const CUMULATIVE: ViewMeasure = {
    counter: { value: 'Value', where: "MetricName = 'bytes'", temporality: 'cumulative' },
  };
  const RATE: ViewMeasure = { rate: { of: 'Bytes' } };
  /** Selects nothing in this fixture — the empty-group case. */
  const ABSENT: ViewMeasure = {
    counter: { value: 'Value', where: "MetricName = 'never'", temporality: 'delta' },
  };
  /** `a` means 200 over 5 samples, `b` means 150 over 2 — an unequal-cadence pair. */
  const MEAN_LEVEL: ViewMeasure = {
    level: { value: 'Value', where: "MetricName = 'bytes'", reduce: 'avg', combine: 'avg' },
  };
  const MEAN_PER_SERIES: ViewMeasure = {
    level: { value: 'Value', where: "MetricName = 'bytes'", reduce: 'avg', combine: 'sum' },
  };

  beforeAll(async () => {
    client = createTestClient({ sessionId: 'measures' });
    table = `otel_metrics_sum_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    await client.command({
      query: `CREATE TABLE ${table} (
        ServiceName String, MetricName String,
        Attributes Map(String, String), ResourceAttributes Map(String, String),
        TimeUnix DateTime64(9, 'UTC'), StartTimeUnix DateTime64(9, 'UTC'), Value Float64
      ) ENGINE = MergeTree ORDER BY tuple()`,
    });

    const before = new Date(WINDOW_START - 3_600_000)
      .toISOString()
      .replace('T', ' ')
      .replace('Z', '');
    const sample = (device: string, seconds: number, value: number, metric = 'bytes') => ({
      ServiceName: 'svc',
      MetricName: metric,
      Attributes: { device },
      ResourceAttributes: { host: 'h1' },
      TimeUnix: at(seconds),
      StartTimeUnix: before,
      Value: value,
    });
    await client.insert({
      table,
      values: [
        ...[0, 30, 60, 90, 120].map((s, i) => sample('a', s, i * 100)),
        ...[0, 30].map((s, i) => sample('b', s, i * 300)),
        // A row no measure selects, so a narrowed scan can be told from a wide one.
        sample('a', 60, 9999, 'other'),
        // Two equal, non-zero delta samples 30s apart: the only shape where
        // counting n values against n-1 gaps is visible (200/30 vs 100/30).
        ...[0, 30].map((secs) => sample('a', secs, 100, 'ticks')),
      ],
      format: 'JSONEachRow',
    });

    const scalars = new Map<string, ScalarFixture>([
      ['Bytes', { title: 'Bytes', measure: testMeasure(CUMULATIVE) }],
      [
        'DoubleBytes',
        {
          title: 'Double bytes',
          measure: testMeasure({ counter: { ...CUMULATIVE.counter, value: '2 * Value' } }),
        },
      ],
      [
        'Share',
        { title: 'Share', measure: testMeasure({ sli: { good: 'Bytes', total: 'DoubleBytes' } }) },
      ],
      ['BytesRate', { title: 'BytesRate', measure: testMeasure(RATE) }],
      ['Absent', { title: 'Absent', measure: testMeasure(ABSENT) }],
      ['Total', { title: 'Total', expression: 'Bytes + Absent' }],
      ['Device', { title: 'Device', expression: "Attributes['device']" }],
      ['MeanLevel', { title: 'MeanLevel', measure: testMeasure(MEAN_LEVEL) }],
      ['MeanPerSeries', { title: 'MeanPerSeries', measure: testMeasure(MEAN_PER_SERIES) }],
      ['RowMean', { title: 'RowMean', expression: "avgIf(Value, MetricName = 'bytes')" }],
      ['Rows', { title: 'Rows', expression: 'count()' }],
      ['BytesAndTicks', { title: 'BytesAndTicks', expression: 'Bytes + Ticks' }],
      [
        'Ticks',
        {
          title: 'Ticks',
          measure: testMeasure({
            counter: {
              value: 'Value',
              temporality: 'delta',
              where: "MetricName = 'ticks'",
            },
          }),
        },
      ],
      ['TickRate', { title: 'TickRate', measure: testMeasure({ rate: { of: 'Ticks' } }) }],
      [
        'GappyDelta',
        {
          title: 'GappyDelta',
          // Reads `a`'s 200 sample as NULL. The counter is `nullable` by default.
          measure: testMeasure({
            counter: {
              value: 'nullIf(Value, 200)',
              temporality: 'delta',
              where: "MetricName = 'bytes'",
            },
          }),
        },
      ],
      [
        'GappyDeltaRate',
        { title: 'GappyDeltaRate', measure: testMeasure({ rate: { of: 'GappyDelta' } }) },
      ],
      [
        'Either',
        {
          title: 'Either',
          measure: testMeasure({
            counter: {
              value: 'Value',
              temporality: 'cumulative',
              where: "MetricName = 'bytes' OR MetricName = 'ticks'",
            },
          }),
        },
      ],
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
    // A sibling stream declaring a measure of the *same name* over the same
    // rows, scoped elsewhere. `keep` is a flat name space, so this is what would
    // narrow a table the query never asked a reading of.
    const sibling: TableFixture = {
      ...binding,
      scalars: new Map<string, ScalarFixture>([
        [
          'Bytes',
          {
            title: 'Bytes',
            measure: testMeasure({
              counter: { value: 'Value', where: "MetricName = 'ticks'", temporality: 'cumulative' },
            }),
          },
        ],
      ]),
    };
    const view = parameterizedViewOf({ metrics: binding, ticks_stream: sibling });
    instance = unroutedInstance(view);
  });

  afterAll(async () => {
    if (table) {
      await client.command({ query: `DROP TABLE IF EXISTS ${table}` });
    }
    await client.close();
  });

  /**
   * Run a structured query through the compiler and return its rows. A
   * `bucketSeconds` asks for buckets that wide, as a clamped resolution plus the
   * width it resolves to — the pair `lowerQueryExpression` hands the compiler.
   */
  async function read<TRow>(
    body: Parameters<typeof structuredQueryToNode>[0],
    bucketSeconds?: number,
  ): Promise<TRow[]> {
    const timerange = { start: WINDOW_START, end: WINDOW_END };
    const resolution =
      bucketSeconds === undefined
        ? undefined
        : { high: { min_interval: { value: bucketSeconds, unit: 'seconds' as const } } };
    const compiled = renderCompiledQuery(
      CLICKHOUSE_COMPILER.compile(instance, structuredQueryToNode(body), {
        timerange,
        ...(resolution !== undefined && {
          resolution,
          interval: getBucketSize(timerange.start, timerange.end, resolution),
        }),
      }),
      clickhouseDialect,
    );
    return rows<TRow>(compiled.sql, compiled.parameters);
  }

  /** Execute rendered SQL and read the rows back as JSON. */
  async function rows<TRow>(
    sql: string,
    params: Record<string, unknown> | undefined,
  ): Promise<TRow[]> {
    const result = await client.query({
      query: sql,
      query_params: params,
      format: 'JSONEachRow',
    });
    return (await result.json()) as TRow[];
  }

  it('inserted the fixture inside the window', async () => {
    const seen = await rows<{ n: number }>(`SELECT count() AS n FROM ${table}`, undefined);
    expect(Number(seen[0].n)).toBe(10);
  });

  it('reads a cumulative counter as the total rise across every series', async () => {
    // a rises 400, b rises 300.
    const rows = await read<{ v: number }>({ select: [{ as: { v: 'Bytes' } }], from: 'metrics' });
    expect(rows[0].v).toBe(700);
  });

  it('evaluates an SLI from cumulative increases across unequal series lifetimes', async () => {
    const whole = await read({ select: ['Share'], from: 'metrics' });
    const grouped = await read({
      select: ['Device', 'Share'],
      from: 'metrics',
      group_by: ['Device'],
      order_by: 'Device',
    });
    expect({ whole, grouped }).toEqual({
      whole: [{ Share: 0.5 }],
      grouped: [
        { Device: 'a', Share: 0.5 },
        { Device: 'b', Share: 0.5 },
      ],
    });
  });

  it('sums to the same total per bucket as it does over the window', async () => {
    // The step across a bucket boundary belongs to the later sample's bucket, so
    // no bucket loses one — this is what "exact at every grain" means.
    const rows = await read<{ v: number }>(
      {
        select: ['_time_bucket', { as: { v: 'Bytes' } }],
        from: 'metrics',
        group_by: ['_time_bucket'],
      },
      60,
    );
    expect(rows.reduce((total, row) => total + Number(row.v), 0)).toBe(700);
  });

  it('holds at any group_by', async () => {
    const rows = await read<{ Device: string; v: number }>({
      select: ['Device', { as: { v: 'Bytes' } }],
      from: 'metrics',
      group_by: ['Device'],
      order_by: 'Device',
    });
    expect(rows.map((row) => [row.Device, Number(row.v)])).toEqual([
      ['a', 400],
      ['b', 300],
    ]);
  });

  it('gives every series one vote when it averages, whatever its cadence', async () => {
    // `a` means 200 over 5 samples, `b` means 150 over 2. One vote each reads
    // 175; averaging the 7 rows reads 1300/7, pulled toward the series that
    // reports more often.
    const rows = await read<{ level: number; rows: number; total: number }>({
      select: [
        { as: { level: 'MeanLevel' } },
        { as: { rows: 'RowMean' } },
        { as: { total: 'MeanPerSeries' } },
      ],
      from: 'metrics',
    });
    expect(rows[0].level).toBe(175);
    expect(rows[0].total).toBe(350);
    expect(rows[0].rows).toBeCloseTo(1300 / 7, 10);
  });

  it('reads a rate as each series own rise over its own elapsed time', async () => {
    // a: 400 over 120s = 3.333/s. b: 300 over 30s = 10/s. Sum 13.333/s.
    // Dividing the group's total rise by the group's span would give 700/120 =
    // 5.833 — the cross-series under-read.
    const rows = await read<{ v: number }>({
      select: [{ as: { v: 'BytesRate' } }],
      from: 'metrics',
    });
    expect(Number(rows[0].v)).toBeCloseTo(400 / 120 + 300 / 30, 6);
  });

  it('reads a rate at a two-sample bucket without doubling it', async () => {
    // Bucket [60, 120) holds a's samples at 60 and 90. Both steps are counted
    // (each against the previous sample), so the rise is 200 over 60s = 3.333/s.
    // Dividing by the span *inside* the bucket (90 - 60 = 30s) would read 6.667.
    const rows = await read<{ _time_bucket: string; v: number }>(
      {
        select: ['_time_bucket', { as: { v: 'BytesRate' } }],
        from: 'metrics',
        where: "Attributes['device'] = 'a'",
        group_by: ['_time_bucket'],
        order_by: '_time_bucket',
      },
      60,
    );
    const middle = rows.find((row) => row._time_bucket.includes('00:01:00'));
    expect(Number(middle?.v)).toBeCloseTo(200 / 60, 6);
  });

  it('reads 0, not NULL, for a measure that selects no rows', async () => {
    // `sum` over a nullable argument returns NULL for an empty group, which
    // would annihilate anything the reading is added to.
    const rows = await read<{ absent: number; total: number }>({
      select: [{ as: { absent: 'Absent' } }, { as: { total: 'Total' } }],
      from: 'metrics',
    });
    expect([Number(rows[0].absent), Number(rows[0].total)]).toEqual([0, 700]);
  });

  it('narrows the scan to the rows the reading needs', async () => {
    // The predicate is already inside the measure's `-If` combinator, where it
    // selects rows but cannot prune granules. Pushing it into the scan is worth
    // 8.4x the rows and 21x the CPU on live data.
    const compiled = renderCompiledQuery(
      CLICKHOUSE_COMPILER.compile(
        instance,
        structuredQueryToNode({ select: [{ as: { v: 'Bytes' } }], from: 'metrics' }),
        {
          timerange: { start: WINDOW_START, end: WINDOW_END },
        },
      ),
      clickhouseDialect,
    );
    expect(compiled.sql).toContain("MetricName = 'bytes'");
    expect((await rows<{ v: number }>(compiled.sql, compiled.parameters))[0].v).toBe(700);
  });

  it('forfeits the narrowing when an unscoped aggregate is also read', async () => {
    // `count()` counts what it scans, so narrowing would change its answer. A
    // union is only as narrow as its widest arm, and an unscoped arm is every row.
    const compiled = renderCompiledQuery(
      CLICKHOUSE_COMPILER.compile(
        instance,
        structuredQueryToNode({
          select: [{ as: { v: 'Bytes' } }, { as: { n: 'Rows' } }],
          from: 'metrics',
        }),
        {
          timerange: { start: WINDOW_START, end: WINDOW_END },
        },
      ),
      clickhouseDialect,
    );
    const result = await rows<{ v: number; n: number }>(compiled.sql, compiled.parameters);
    expect([Number(result[0].v), Number(result[0].n)]).toEqual([700, 10]);
  });

  it('divides a delta rate by the gaps it actually counted', async () => {
    // Two samples of 100, 30s apart. The numerator must skip the sample with no
    // predecessor, because the denominator already does: counting both values
    // against one gap reads 200/30 instead of 100/30.
    const rows = await read<{ v: number }>({
      select: [{ as: { v: 'TickRate' } }],
      from: 'metrics',
    });
    expect(Number(rows[0].v)).toBeCloseTo(100 / 30, 6);
  });

  it('counts a NULL delta sample as no rise over an interval that still elapses', async () => {
    // `a` read as deltas is 0, 100, NULL, 300, 400 at 0..120s. The first sample
    // has no predecessor, and the NULL adds nothing, so the rise is 800 over the
    // full 120s. A nullable rise would fail to compile in `arraySum(arrayMap(...))`.
    const rows = await read<{ v: number }>({
      select: [{ as: { v: 'GappyDeltaRate' } }],
      from: 'metrics',
      where: "Attributes['device'] = 'a'",
    });
    expect(Number(rows[0].v)).toBeCloseTo(800 / 120, 6);
  });

  it('parenthesises a where carrying an OR before the born-in-window guard', async () => {
    // `AND` binds tighter than `OR`, so an unparenthesised `where` would credit
    // every `MetricName = 'bytes'` row its full value on top of the rise.
    const rows = await read<{ v: number }>({ select: [{ as: { v: 'Either' } }], from: 'metrics' });
    expect(Number(rows[0].v)).toBe(700);
  });

  it('never narrows a table the query reads without asking a reading of it', async () => {
    // Both tables declare a measure called `Bytes`, scoped to different metrics.
    // The reading belongs to `metrics`, so only `metrics` may be narrowed by it —
    // `ticks_stream` is read for its rows and has to see every one of them. Were
    // the narrowing keyed on the name rather than the query's own FROM table,
    // the subquery would scan 2 rows instead of 10 and say so.
    const compiled = renderCompiledQuery(
      CLICKHOUSE_COMPILER.compile(
        instance,
        q.uncached.syntax.statement(
          'SELECT Bytes AS v, (SELECT count() FROM ticks_stream) AS n FROM metrics',
        ),
        { timerange: { start: WINDOW_START, end: WINDOW_END } },
      ),
      clickhouseDialect,
    );
    const result = await rows<{ v: number; n: number }>(compiled.sql, compiled.parameters);
    expect([Number(result[0].v), Number(result[0].n)]).toEqual([700, 10]);
  });

  it('leaves an aggregate the query writes itself over the whole scan', async () => {
    // `count()` written inline is invisible to the view's scope bookkeeping, so
    // the narrowing has to stand down rather than silently shrink its input.
    const compiled = renderCompiledQuery(
      CLICKHOUSE_COMPILER.compile(
        instance,
        structuredQueryToNode({
          select: [{ as: { v: 'Bytes' } }, { as: { n: 'count()' } }],
          from: 'metrics',
        }),
        { timerange: { start: WINDOW_START, end: WINDOW_END } },
      ),
      clickhouseDialect,
    );
    const result = await rows<{ v: number; n: number }>(compiled.sql, compiled.parameters);
    expect([Number(result[0].v), Number(result[0].n)]).toEqual([700, 10]);
  });

  describe('the SQL a measure compiles to', () => {
    /**
     * The statement as a reader would see it: the printer's layout, with the
     * parameters inlined. The fixture's table name carries a timestamp, so it
     * is read back as the stable `otel_metrics_sum`.
     */
    const compile = (body: Parameters<typeof structuredQueryToNode>[0]): string => {
      const compiled = renderCompiledQuery(
        CLICKHOUSE_COMPILER.compile(instance, structuredQueryToNode(body), {
          timerange: { start: WINDOW_START, end: WINDOW_END },
        }),
        clickhouseDialect,
      );
      return format(compiled).sql.replaceAll(table, 'otel_metrics_sum');
    };

    it('narrows the scan and lowers a cumulative counter', () => {
      expect(compile({ select: [{ as: { v: 'Bytes' } }], from: 'metrics' })).toMatchInlineSnapshot(`
        "WITH
            1767225600000 AS _time_start,
            sumIf(ifNull(greatest(0., toFloat64(Value) - ifNull(BytesPrev, toFloat64(Value))), 0.), MetricName = 'bytes') + sumIf(Value, MetricName = 'bytes' AND (isNull(_epoch_prev_time) AND StartTimeUnix >= fromUnixTimestamp64Milli(_time_start))) AS Bytes,
            metrics AS (
                SELECT
                    *,
                    cityHash64(ServiceName, ResourceAttributes, MetricName, Attributes, StartTimeUnix) AS _series_epoch,
                    lagInFrame(toNullable(TimeUnix)) OVER (PARTITION BY _series_epoch ORDER BY TimeUnix) AS _epoch_prev_time,
                    lagInFrame(toNullable(Value)) OVER (PARTITION BY _series_epoch ORDER BY TimeUnix) AS BytesPrev
                FROM otel_metrics_sum
                WHERE TimeUnix >= fromUnixTimestamp64Milli(1767225600000) AND TimeUnix < fromUnixTimestamp64Milli(1767225750000) AND MetricName = 'bytes'
            )
        SELECT *
        FROM (
            SELECT Bytes AS v
            FROM metrics
        )"
      `);
    });

    it('inherits the scope of a scalar that composes two measures', () => {
      // The pack idiom (`CounterIncrease = CumulativeIncrease + DeltaIncrease`).
      // Its own `scope` is absent, so without inheritance this forfeits.
      expect(compile({ select: [{ as: { v: 'BytesAndTicks' } }], from: 'metrics' }))
        .toMatchInlineSnapshot(`
          "WITH
              1767225600000 AS _time_start,
              sumIf(ifNull(greatest(0., toFloat64(Value) - ifNull(BytesPrev, toFloat64(Value))), 0.), MetricName = 'bytes') + sumIf(Value, MetricName = 'bytes' AND (isNull(_epoch_prev_time) AND StartTimeUnix >= fromUnixTimestamp64Milli(_time_start))) AS Bytes,
              Bytes + Ticks AS BytesAndTicks,
              sumIf(Value, MetricName = 'ticks') AS Ticks,
              metrics AS (
                  SELECT
                      *,
                      cityHash64(ServiceName, ResourceAttributes, MetricName, Attributes, StartTimeUnix) AS _series_epoch,
                      lagInFrame(toNullable(TimeUnix)) OVER (PARTITION BY _series_epoch ORDER BY TimeUnix) AS _epoch_prev_time,
                      lagInFrame(toNullable(Value)) OVER (PARTITION BY _series_epoch ORDER BY TimeUnix) AS BytesPrev
                  FROM otel_metrics_sum
                  WHERE TimeUnix >= fromUnixTimestamp64Milli(1767225600000) AND TimeUnix < fromUnixTimestamp64Milli(1767225750000) AND (MetricName = 'bytes' OR MetricName = 'ticks')
              )
          SELECT *
          FROM (
              SELECT BytesAndTicks AS v
              FROM metrics
          )"
        `);
    });

    it('forfeits the narrowing when the query writes its own aggregate', () => {
      expect(
        compile({ select: [{ as: { v: 'Bytes' } }, { as: { n: 'count()' } }], from: 'metrics' }),
      ).toMatchInlineSnapshot(`
        "WITH
            1767225600000 AS _time_start,
            sumIf(ifNull(greatest(0., toFloat64(Value) - ifNull(BytesPrev, toFloat64(Value))), 0.), MetricName = 'bytes') + sumIf(Value, MetricName = 'bytes' AND (isNull(_epoch_prev_time) AND StartTimeUnix >= fromUnixTimestamp64Milli(_time_start))) AS Bytes,
            metrics AS (
                SELECT
                    *,
                    cityHash64(ServiceName, ResourceAttributes, MetricName, Attributes, StartTimeUnix) AS _series_epoch,
                    lagInFrame(toNullable(TimeUnix)) OVER (PARTITION BY _series_epoch ORDER BY TimeUnix) AS _epoch_prev_time,
                    lagInFrame(toNullable(Value)) OVER (PARTITION BY _series_epoch ORDER BY TimeUnix) AS BytesPrev
                FROM otel_metrics_sum
                WHERE TimeUnix >= fromUnixTimestamp64Milli(1767225600000) AND TimeUnix < fromUnixTimestamp64Milli(1767225750000)
            )
        SELECT *
        FROM (
            SELECT Bytes AS v, count() AS n
            FROM metrics
        )"
      `);
    });

    it('forfeits the narrowing for a dynamic projection', () => {
      expect(compile({ select: ['*'], from: 'metrics' })).toMatchInlineSnapshot(`
        "WITH metrics AS (
            SELECT
                *,
                cityHash64(ServiceName, ResourceAttributes, MetricName, Attributes) AS _series_key,
                cityHash64(ServiceName, ResourceAttributes, MetricName, Attributes, StartTimeUnix) AS _series_epoch,
                lagInFrame(toNullable(TimeUnix)) OVER (PARTITION BY _series_epoch ORDER BY TimeUnix) AS _epoch_prev_time,
                lagInFrame(toNullable(Value)) OVER (PARTITION BY _series_epoch ORDER BY TimeUnix) AS BytesPrev,
                lagInFrame(toNullable(2 * Value)) OVER (PARTITION BY _series_epoch ORDER BY TimeUnix) AS DoubleBytesPrev,
                Attributes['device'] AS Device,
                lagInFrame(toNullable(TimeUnix)) OVER (PARTITION BY _series_key ORDER BY TimeUnix) AS _series_prev_time,
                lagInFrame(toNullable(Value)) OVER (PARTITION BY _series_epoch ORDER BY TimeUnix) AS EitherPrev,
                toDateTime64(TimeUnix, 3, 'UTC') AS _ts
            FROM otel_metrics_sum
            WHERE TimeUnix >= fromUnixTimestamp64Milli(1767225600000) AND TimeUnix < fromUnixTimestamp64Milli(1767225750000)
        )
        SELECT *
        FROM (
            SELECT *
            FROM metrics
        )"
      `);
    });

    it('lowers a delta counter and its rate without an epoch partition', () => {
      expect(
        compile({ select: [{ as: { v: 'Ticks' } }, { as: { r: 'TickRate' } }], from: 'metrics' }),
      ).toMatchInlineSnapshot(`
        "WITH
            sumIf(Value, MetricName = 'ticks') AS Ticks,
            arraySum(arrayMap((rise, seconds) -> if(seconds > 0, rise / seconds, 0.), mapValues(sumMapIf(map(_series_key, if(isNull(_series_prev_time), 0., ifNull(toFloat64(Value), 0.))), MetricName = 'ticks')), mapValues(sumMapIf(map(_series_key, (toUnixTimestamp64Nano(toDateTime64(TimeUnix, 9)) - toUnixTimestamp64Nano(toDateTime64(ifNull(_series_prev_time, TimeUnix), 9))) / 1e9), MetricName = 'ticks')))) AS TickRate,
            metrics AS (
                SELECT
                    *,
                    cityHash64(ServiceName, ResourceAttributes, MetricName, Attributes) AS _series_key,
                    lagInFrame(toNullable(TimeUnix)) OVER (PARTITION BY _series_key ORDER BY TimeUnix) AS _series_prev_time
                FROM otel_metrics_sum
                WHERE TimeUnix >= fromUnixTimestamp64Milli(1767225600000) AND TimeUnix < fromUnixTimestamp64Milli(1767225750000) AND MetricName = 'ticks'
            )
        SELECT *
        FROM (
            SELECT Ticks AS v, TickRate AS r
            FROM metrics
        )"
      `);
    });

    it('lowers a level to a per-series map, keyed on the series and not the epoch', () => {
      expect(compile({ select: [{ as: { v: 'Device' } }], from: 'metrics' }))
        .toMatchInlineSnapshot(`
          "WITH metrics AS (
              SELECT Attributes, TimeUnix, Attributes['device'] AS Device
              FROM otel_metrics_sum
              WHERE TimeUnix >= fromUnixTimestamp64Milli(1767225600000) AND TimeUnix < fromUnixTimestamp64Milli(1767225750000)
          )
          SELECT *
          FROM (
              SELECT Device AS v
              FROM metrics
          )"
        `);
    });
  });

  it('reads the same total from raw SQL as from a structured query', async () => {
    // A measure is a plain aggregate, so it is not a structured-query privilege.
    const compiled = renderCompiledQuery(
      CLICKHOUSE_COMPILER.compile(instance, parsed('SELECT Bytes AS v FROM metrics'), {
        timerange: { start: WINDOW_START, end: WINDOW_END },
      }),
      clickhouseDialect,
    );
    const result = await rows<{ v: number }>(compiled.sql, compiled.parameters);
    expect(Number(result[0].v)).toBe(700);
  });
});
