import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testMeasure } from '@noemata/frames/shared/testing/test_measure.ts';
import { structuredQueryToNode } from '@noemata/sql/structured_query_to_node.ts';
import { renderCompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import type { QueryFragmentObject } from '@noemata/sql/query_fragment.ts';
import { q } from '@noemata/sql/query_node.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { ScalarFixture, TableFixture } from '@noemata/frames/shared/testing/view_fixtures.ts';
import type { ParameterizedViewNode } from '@noemata/frames/shared/view/model/parameterized_view_node.ts';
import { getBucketSize } from '@noemata/std/timerange/timerange_utils.ts';
import type { ViewInstanceNode } from '@noemata/frames/shared/view/model/view_instance_node.ts';
import { unroutedInstance } from '@noemata/frames/shared/testing/compile_view.ts';
import { createTestClient } from '../../testing/test_client.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';
import { parameterizedViewOf } from '../../testing/clickhouse_view_fixtures.ts';
import { CLICKHOUSE_COMPILER } from '../../testing/clickhouse_compiler_driver.ts';

/** The structured selects these tests read, each from `metrics`. */
interface StructuredQuery {
  select: Array<string | { as: Record<string, string> }>;
  from: 'metrics';
  where?: string;
  group_by?: string[];
  order_by?: string;
}

/**
 * A cumulative rate read with and without window functions. A query whose
 * groups hold whole epochs reads each epoch's first and last sample; any other
 * query reads every step through `lagInFrame`. Each case runs the same query
 * twice, once as written and once with `Value >= 0` added to its `WHERE`. The
 * filter keeps every row but reads a column outside the series epoch, so it
 * forces the windowed form, and the two readings must agree.
 *
 * Samples over a 300 s window, every 30 s:
 *
 * | series     | epoch start | samples (t → value)                       | rise | seconds |
 * | ---------- | ----------- | ----------------------------------------- | ---- | ------- |
 * | `h1`/`a`   | before      | 0→0, 30→60, …, 240→480                    | 480  | 240     |
 * | `h1`/`b`   | before      | 0→1000, 30→1100, …, 120→1400              | 400  | 120     |
 * | `h1`/`b`   | 140 s       | 150→10, 180→70, 210→130, 240→190          | 180  | 90      |
 * | `h2`/`c`   | before      | 60→500                                    | 0    | 0       |
 * | `h2`/`d`   | before      | 0→5, 30→35, 60→65                         | 60   | 60      |
 *
 * `b` resets inside the window, so it reads one rate over both epochs:
 * 580 / 210. `c` has one sample and reads 0.
 */
describe('rate over whole epochs (ClickHouse integration)', () => {
  let client: ClickHouseClientLike;
  let table = '';
  let instance: ViewInstanceNode;

  const WINDOW_START = Date.UTC(2026, 0, 1, 0, 0, 0);
  const WINDOW_END = WINDOW_START + 300_000;
  const at = (milliseconds: number): string =>
    new Date(milliseconds).toISOString().replace('T', ' ').replace('Z', '');
  const inWindow = (seconds: number): string => at(WINDOW_START + seconds * 1000);

  const RATE_A = 480 / 240;
  const RATE_B = 580 / 210;
  const RATE_D = 60 / 60;

  beforeAll(async () => {
    client = createTestClient({ sessionId: 'rate-epochs' });
    table = `otel_metrics_sum_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    await client.command({
      query: `CREATE TABLE ${table} (
        ServiceName String, MetricName String,
        Attributes Map(String, String), ResourceAttributes Map(String, String),
        TimeUnix DateTime64(9, 'UTC'), StartTimeUnix DateTime64(9, 'UTC'), Value Float64
      ) ENGINE = MergeTree ORDER BY tuple()`,
    });

    const before = at(WINDOW_START - 3_600_000);
    const sample = (
      host: string,
      device: string,
      start: string,
      seconds: number,
      value: number,
      metric = 'bytes',
    ) => ({
      ServiceName: 'svc',
      MetricName: metric,
      Attributes: { device },
      ResourceAttributes: { host },
      TimeUnix: inWindow(seconds),
      StartTimeUnix: start,
      Value: value,
    });
    const every30 = (from: number, to: number) =>
      Array.from({ length: (to - from) / 30 + 1 }, (_, index) => from + index * 30);
    await client.insert({
      table,
      values: [
        ...every30(0, 240).map((s) => sample('h1', 'a', before, s, s * 2)),
        ...every30(0, 120).map((s, i) => sample('h1', 'b', before, s, 1000 + i * 100)),
        ...every30(150, 240).map((s, i) => sample('h1', 'b', inWindow(140), s, 10 + i * 60)),
        sample('h2', 'c', before, 60, 500),
        ...every30(0, 60).map((s, i) => sample('h2', 'd', before, s, 5 + i * 30)),
        // A row the rate does not select, so a narrowed scan can be told apart.
        sample('h1', 'a', before, 90, 9999, 'other'),
      ],
      format: 'JSONEachRow',
    });

    const scalars = new Map<string, ScalarFixture>([
      ['Host', { title: 'Host', expression: "ResourceAttributes['host']" }],
      ['Device', { title: 'Device', expression: "Attributes['device']" }],
      [
        'Bytes',
        {
          title: 'Bytes',
          measure: testMeasure({
            counter: { value: 'Value', where: "MetricName = 'bytes'", temporality: 'cumulative' },
          }),
        },
      ],
      ['BytesRate', { title: 'BytesRate', measure: testMeasure({ rate: { of: 'Bytes' } }) }],
      [
        'Never',
        {
          title: 'Never',
          measure: testMeasure({
            counter: { value: 'Value', where: "MetricName = 'never'", temporality: 'cumulative' },
          }),
        },
      ],
      ['NeverRate', { title: 'NeverRate', measure: testMeasure({ rate: { of: 'Never' } }) }],
    ]);
    const binding: TableFixture = {
      table,
      timestamp: q.cached.syntax.expression('TimeUnix'),
      timeseries: {
        identity: [
          q.cached.syntax.expression('ServiceName'),
          q.cached.syntax.expression('Host'),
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

  /** Compiles `body` over the test window, with `bucketSeconds`-wide buckets when set. */
  function compile(body: StructuredQuery, bucketSeconds?: number): QueryFragmentObject {
    const timerange = { start: WINDOW_START, end: WINDOW_END };
    const resolution =
      bucketSeconds === undefined
        ? undefined
        : { high: { min_interval: { value: bucketSeconds, unit: 'seconds' as const } } };
    return renderCompiledQuery(
      CLICKHOUSE_COMPILER.compile(instance, structuredQueryToNode(body), {
        timerange,
        ...(resolution !== undefined && {
          resolution,
          interval: getBucketSize(timerange.start, timerange.end, resolution),
        }),
      }),
      clickhouseDialect,
    );
  }

  async function rows<TRow>(compiled: QueryFragmentObject): Promise<TRow[]> {
    const result = await client.query({
      query: compiled.sql,
      query_params: compiled.parameters,
      format: 'JSONEachRow',
    });
    return (await result.json()) as TRow[];
  }

  /** Reads `body` both ways, checks which form each compiled to, and returns both readings. */
  async function readBothWays<TRow>(
    body: StructuredQuery,
  ): Promise<{ epochs: TRow[]; steps: TRow[] }> {
    // `Value >= 0` keeps every row and forces the windowed form.
    const where = body.where === undefined ? 'Value >= 0' : `(${body.where}) AND Value >= 0`;
    const epochs = compile(body);
    const steps = compile({ ...body, where });
    expect(epochs.sql).not.toContain('lagInFrame');
    expect(steps.sql).toContain('lagInFrame');
    return { epochs: await rows<TRow>(epochs), steps: await rows<TRow>(steps) };
  }

  it('reads the rate of every series over the window', async () => {
    const { epochs, steps } = await readBothWays<{ v: number }>({
      select: [{ as: { v: 'BytesRate' } }],
      from: 'metrics',
    });
    expect(Number(epochs[0].v)).toBeCloseTo(RATE_A + RATE_B + RATE_D, 9);
    expect(Number(epochs[0].v)).toBeCloseTo(Number(steps[0].v), 9);
  });

  it('reads one rate per group when the groups hold whole series', async () => {
    const byHost = await readBothWays<{ Host: string; v: number }>({
      select: ['Host', { as: { v: 'BytesRate' } }],
      from: 'metrics',
      group_by: ['Host'],
      order_by: 'Host',
    });
    const byDevice = await readBothWays<{ Device: string; v: number }>({
      select: ['Device', { as: { v: 'BytesRate' } }],
      from: 'metrics',
      where: "Host = 'h1' OR Device = 'd'",
      group_by: ['Device'],
      order_by: 'Device',
    });
    const readings = (result: Array<{ v: number } & Record<string, unknown>>, key: string) =>
      result.map((row) => [row[key], Number(Number(row.v).toFixed(9))]);
    expect(readings(byHost.epochs, 'Host')).toEqual([
      ['h1', Number((RATE_A + RATE_B).toFixed(9))],
      ['h2', RATE_D],
    ]);
    expect(readings(byHost.epochs, 'Host')).toEqual(readings(byHost.steps, 'Host'));
    expect(readings(byDevice.epochs, 'Device')).toEqual([
      ['a', RATE_A],
      ['b', Number(RATE_B.toFixed(9))],
      ['d', RATE_D],
    ]);
    expect(readings(byDevice.epochs, 'Device')).toEqual(readings(byDevice.steps, 'Device'));
  });

  it('reads 0 for a rate that selects no rows', async () => {
    const { epochs, steps } = await readBothWays<{ v: number }>({
      select: [{ as: { v: 'NeverRate' } }],
      from: 'metrics',
    });
    expect([Number(epochs[0].v), Number(steps[0].v)]).toEqual([0, 0]);
  });

  it('reads every step when the query buckets by time', async () => {
    // A bucket splits each epoch, and the step into a bucket belongs to it, so
    // the windowed form is the only exact one here.
    const compiled = compile(
      {
        select: ['_time_bucket', { as: { v: 'BytesRate' } }],
        from: 'metrics',
        where: "Device = 'a'",
        group_by: ['_time_bucket'],
        order_by: '_time_bucket',
      },
      60,
    );
    expect(compiled.sql).toContain('lagInFrame');
    const result = await rows<{ v: number }>(compiled);
    expect(result.map((row) => Number(row.v))).toEqual([2, 2, 2, 2, 2]);
  });

  /**
   * Compiles raw SQL with each `{steps}` replaced by `''`, and again by
   * `' AND Value >= 0'`, which forces the windowed form at that level.
   * Returns both readings.
   */
  async function readSQLBothWays<TRow>(
    sql: string,
  ): Promise<{ epochs: TRow[]; steps: TRow[]; epochSQL: string; stepSQL: string }> {
    const compileSQL = (text: string): QueryFragmentObject =>
      renderCompiledQuery(
        CLICKHOUSE_COMPILER.compile(instance, clickhouseDialect.parseOrThrow(q.uncached, text), {
          timerange: { start: WINDOW_START, end: WINDOW_END },
        }),
        clickhouseDialect,
      );
    const epochs = compileSQL(sql.replaceAll('{steps}', ''));
    const steps = compileSQL(sql.replaceAll('{steps}', ' AND Value >= 0'));
    return {
      epochs: await rows<TRow>(epochs),
      steps: await rows<TRow>(steps),
      epochSQL: epochs.sql,
      stepSQL: steps.sql,
    };
  }

  /** Rows with every number rounded to 9 decimals, so float noise does not fail a comparison. */
  const rounded = (result: Array<Record<string, unknown>>) =>
    result.map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([key, value]) => [
          key,
          typeof value === 'number' ? Number(value.toFixed(9)) : value,
        ]),
      ),
    );

  it('reads every grouping set from whole epochs', async () => {
    const { epochs, steps, epochSQL, stepSQL } = await readSQLBothWays<Record<string, unknown>>(
      `SELECT Host, Device, BytesRate AS v FROM metrics WHERE MetricName = 'bytes'{steps}
       GROUP BY GROUPING SETS ((Host), (Device), ()) ORDER BY Host, Device`,
    );
    expect(epochSQL).not.toContain('lagInFrame');
    expect(stepSQL).toContain('lagInFrame');
    expect(rounded(epochs)).toEqual(rounded(steps));
    expect(rounded(epochs)).toContainEqual({
      Host: '',
      Device: '',
      v: Number((RATE_A + RATE_B + RATE_D).toFixed(9)),
    });
    expect(rounded(epochs)).toContainEqual({
      Host: 'h1',
      Device: '',
      v: Number((RATE_A + RATE_B).toFixed(9)),
    });
  });

  it('reads a grouped subquery under a cross join the same both ways', async () => {
    // The host page's top-processes shape: a grouped subquery over the view
    // table, joined to an ungrouped one. Each subquery is its own level.
    const { epochs, steps, epochSQL, stepSQL } = await readSQLBothWays<Record<string, unknown>>(
      `SELECT t.Device AS Device, t.v AS v, t.v / m.total AS share
       FROM (SELECT Device, BytesRate AS v FROM metrics WHERE Host = 'h1'{steps} GROUP BY Device) AS t
       CROSS JOIN (SELECT BytesRate AS total FROM metrics WHERE MetricName = 'bytes'{steps}) AS m
       ORDER BY v DESC`,
    );
    expect(epochSQL).not.toContain('lagInFrame');
    expect(stepSQL).toContain('lagInFrame');
    expect(rounded(epochs)).toEqual(rounded(steps));
    expect(rounded(epochs).map((row) => row.Device)).toEqual(['b', 'a']);
  });

  it('reads a rate grouped and filtered by an output alias from whole epochs', async () => {
    const { epochs, steps, epochSQL, stepSQL } = await readSQLBothWays<Record<string, unknown>>(
      `SELECT Attributes['device'] AS Dev, BytesRate AS v FROM metrics
       WHERE Dev != 'c'{steps} GROUP BY Dev ORDER BY Dev`,
    );
    expect(epochSQL).not.toContain('lagInFrame');
    expect(stepSQL).toContain('lagInFrame');
    expect(rounded(epochs)).toEqual(rounded(steps));
    expect(rounded(epochs).map((row) => row.Dev)).toEqual(['a', 'b', 'd']);
  });

  it('reads a filter on a subquery of another table the windowed way', async () => {
    const { epochs, steps, epochSQL } = await readSQLBothWays<Record<string, unknown>>(
      `SELECT Device, BytesRate AS v FROM metrics
       WHERE Device IN (SELECT 'a' UNION ALL SELECT 'd'){steps} GROUP BY Device ORDER BY Device`,
    );
    expect(epochSQL).toContain('lagInFrame');
    expect(rounded(epochs)).toEqual(rounded(steps));
    expect(rounded(epochs)).toEqual([
      { Device: 'a', v: RATE_A },
      { Device: 'd', v: RATE_D },
    ]);
  });

  it('compiles a CTE whose IN subquery reads an earlier CTE, and moves the IN into its scan', async () => {
    // The process tree shape: `usage` reads the rates of the members an
    // earlier CTE selects. `Value >= 0` forces the windowed form.
    const compiled = renderCompiledQuery(
      CLICKHOUSE_COMPILER.compile(
        instance,
        clickhouseDialect.parseOrThrow(
          q.uncached,
          `WITH picks AS MATERIALIZED (SELECT Host AS h, Device AS d FROM metrics WHERE Host = 'h2' GROUP BY h, d),
           usage AS (SELECT Device, BytesRate AS v, count() AS n FROM metrics
             WHERE (Host, Device) IN (SELECT h, d FROM picks) AND Value >= 0 GROUP BY Device)
           SELECT Device, v, n FROM usage ORDER BY Device`,
        ),
        { timerange: { start: WINDOW_START, end: WINDOW_END } },
      ),
      clickhouseDialect,
    );
    const usage = compiled.sql.slice(compiled.sql.indexOf('usage AS ('));
    const scan = usage.slice(usage.indexOf('metrics AS ('), usage.indexOf(') SELECT'));
    expect(scan).toContain('lagInFrame');
    expect(scan).toContain('(Host, Device) IN (SELECT h, d FROM picks)');
    expect(usage.slice(usage.indexOf(') SELECT'))).not.toContain('IN (SELECT');
    const result = await rows<{ Device: string; v: number; n: string }>(compiled);
    expect(result.map((row) => [row.Device, Number(row.v), Number(row.n)])).toEqual([
      ['c', 0, 1],
      ['d', RATE_D, 3],
    ]);
  });

  it('moves a filter on the series into the scan below the window', async () => {
    const compiled = compile({
      select: ['Device', { as: { v: 'BytesRate' } }, { as: { n: 'count()' } }],
      from: 'metrics',
      where: "Host = 'h2' AND Value >= 0",
      group_by: ['Device'],
      order_by: 'Device',
    });
    const scan = compiled.sql.slice(
      compiled.sql.indexOf('metrics AS ('),
      compiled.sql.indexOf(') SELECT'),
    );
    expect(scan).toContain('lagInFrame');
    expect(scan).toContain("AND Host = 'h2'");
    expect(scan).not.toContain('Value >= 0');
    const result = await rows<{ Device: string; v: number; n: string }>(compiled);
    expect(result.map((row) => [row.Device, Number(row.v), Number(row.n)])).toEqual([
      ['c', 0, 1],
      ['d', RATE_D, 3],
    ]);
  });
});
