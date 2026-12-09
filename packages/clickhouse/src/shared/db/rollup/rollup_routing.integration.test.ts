import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { DBQueryContext } from '@noemata/frames/shared/db/frame_runtime.ts';
import { structuredQueryToNode } from '@noemata/sql/structured_query_to_node.ts';
import { q } from '@noemata/sql/query_node.ts';
import { createTestClient } from '../../testing/test_client.ts';
import {
  expectRead,
  readsRaw,
  RollupDifferential,
  routes,
  untilCanonicalKeys,
} from '../../testing/rollup_differential.ts';
import { uniqueTestPrefix } from '../../testing/unique_test_prefix.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';

const MINUTE = 60_000;
/** The window every query reads, on 5m bucket boundaries. */
const WINDOW_START = Date.UTC(2026, 0, 1, 0, 0, 0);
const WINDOW_END = WINDOW_START + 60 * MINUTE;
/** Rows at or after this instant reach the rollup through its materialized view; earlier rows through the backfill. */
const CUTOVER = WINDOW_START + 25 * MINUTE;
const DECLARATION = '@frames/views/spans/acceleration.resources.json#by_pod/1m';

/** Creates sparse rows so `OrNull` measures have empty buckets. */
const SLOW_ERROR = "StatusCode = 'Error' AND Duration > 380";

/** Compare `any` and sketch results apart, because they can differ between the reads. */
const APPROXIMATE = ['Latency', 'SlowErrorPods', 'SlowErrorLatency', 'Latencies', 'AnyError'];
const MEASURES = [
  'Requests',
  'Errors',
  'ErrorRate',
  'MeanDuration',
  'SlowErrorCount',
  'SlowErrorTotal',
  'SlowErrorMean',
  'SlowErrorMax',
  'LastDuration',
  'LastSlowError',
  'FirstStatus',
  'DurationSpread',
  ...APPROXIMATE,
];

const SCALARS: Record<string, string> = {
  Pod: "ResourceAttributes['k8s.pod.name']",
  // Defines `Failures` without changing the rollup's declared measures.
  IsError: "StatusCode = 'Error'",
  // These measures are undeclared. The rollup stores the states of the first two.
  Failures: 'countIf(IsError)',
  FailureShare: 'Failures / Requests',
  Timeouts: "countIf(StatusCode = 'Timeout')",
  Requests: 'count()',
  Errors: "countIf(StatusCode = 'Error')",
  ErrorRate: 'Errors / Requests',
  MeanDuration: 'avg(Duration)',
  Latency: 'quantile(0.9)(Duration)',
  SlowErrorCount: `countOrNullIf(${SLOW_ERROR})`,
  SlowErrorTotal: `sumIfOrNull(Duration, ${SLOW_ERROR})`,
  SlowErrorMean: `avgOrNullIf(Duration, ${SLOW_ERROR})`,
  SlowErrorMax: `maxOrNullIf(Duration, ${SLOW_ERROR})`,
  SlowErrorPods: `uniqOrNullIf(ResourceAttributes['k8s.pod.name'], ${SLOW_ERROR})`,
  SlowErrorLatency: `quantileOrNullIf(0.9)(Duration, ${SLOW_ERROR})`,
  Latencies: 'quantilesOrNull(0.9, 0.95)(Duration)',
  // The service breaks ties between the pods of different services that share a timestamp.
  LastDuration: 'argMax(Duration, tuple(Timestamp, ServiceName))',
  LastSlowError: `argMaxIfOrNull(Duration, tuple(Timestamp, ServiceName), ${SLOW_ERROR})`,
  FirstStatus: 'argMin(StatusCode, tuple(Timestamp, ServiceName))',
  DurationSpread:
    'arraySum(mapValues(maxMap(map(StatusCode, Duration)))) - arraySum(mapValues(minMap(map(StatusCode, Duration))))',
  AnyError: "anyIf(StatusCode, StatusCode = 'Error')",
};

interface SpanRow {
  Timestamp: string;
  ServiceName: string;
  StatusCode: string;
  Duration: number;
  ResourceAttributes: Record<string, string>;
}

function timestamp(ms: number): string {
  return new Date(ms).toISOString().replace('T', ' ').replace('Z', '');
}

/** A span every 10 seconds per service and pod, from 10 minutes before the window to 10 minutes after it. */
function spans(): SpanRow[] {
  const rows: SpanRow[] = [];
  for (const [service, pods] of [
    ['checkout', ['checkout-1', 'checkout-2']],
    ['cart', ['cart-1']],
  ] as const) {
    for (const [p, pod] of pods.entries()) {
      let k = 0;
      for (
        let at = WINDOW_START - 10 * MINUTE + p * 3_000;
        at < WINDOW_END + 10 * MINUTE;
        at += 10_000
      ) {
        rows.push({
          Timestamp: timestamp(at),
          ServiceName: service,
          StatusCode: k % 7 === 0 ? 'Error' : 'Ok',
          Duration: (k * 37) % 400,
          ResourceAttributes: { 'k8s.pod.name': pod },
        });
        k++;
      }
    }
  }
  return rows;
}

/** `rows` without the columns that {@link APPROXIMATE} names. */
function exactPart(rows: Record<string, unknown>[]) {
  return rows.map((row) =>
    Object.fromEntries(Object.entries(row).filter(([key]) => !APPROXIMATE.includes(key))),
  );
}

/**
 * Routing against a real rollup: a source table, a 1m rollup that a resources
 * file declares, rendered by the ClickHouse renderers and filled by its
 * materialized view and a backfill, and an engine whose discovery reports the
 * rollup as the ledger would. Each read is compared with the read of an
 * engine that discovers no rollup.
 */
describe('rollup routing (ClickHouse integration)', () => {
  let client: ClickHouseClientLike;
  let source = '';
  let differential: RollupDifferential;
  let target = '';

  beforeAll(async () => {
    client = createTestClient();
    source = uniqueTestPrefix('otel_route_source');
    await client.command({
      query: `CREATE TABLE ${source} (
        Timestamp DateTime64(9, 'UTC'), ServiceName LowCardinality(String),
        StatusCode LowCardinality(String), Duration Float64,
        ResourceAttributes Map(LowCardinality(String), String)
      ) ENGINE = MergeTree ORDER BY (ServiceName, Timestamp)`,
    });
    const all = spans();
    const insert = async (values: SpanRow[]) =>
      client.insert({ table: source, values, format: 'JSONEachRow' });
    differential = await RollupDifferential.create({
      client,
      source,
      frame: 'views/spans',
      cutoverMs: CUTOVER,
      backfillFromMs: WINDOW_START - 60 * MINUTE,
      insert: async (phase) => {
        await insert(
          all.filter((row) =>
            phase === 'before'
              ? row.Timestamp < timestamp(CUTOVER)
              : row.Timestamp >= timestamp(CUTOVER),
          ),
        );
      },
      files: {
        '@frames/views/spans.frame.json': {
          view: {
            tables: {
              spans: {
                table: {
                  from: source,
                  timestamp: 'Timestamp',
                  where: "ServiceName != ''",
                  with: SCALARS,
                },
              },
            },
          },
        },
        '@frames/views/spans/acceleration.resources.json': {
          resources: {
            by_pod: {
              enabled: true,
              rollup: {
                from: 'spans',
                dimensions: ['ServiceName', 'Pod'],
                measures: MEASURES,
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
    if (source) {
      await client.command({ query: `DROP TABLE IF EXISTS ${source}` });
    }
    await client.close();
  });

  const CONTEXT: DBQueryContext = {
    timerange: { start: WINDOW_START, end: WINDOW_END },
    resolution: { interval: { value: 5, unit: 'minutes' } },
    interval: { value: 5, unit: 'minutes' },
    filters: [{ expression: "Pod != 'checkout-2'" }],
  };

  /** A window whose start and end both fall inside a 1m bucket. */
  const EDGES: DBQueryContext = {
    ...CONTEXT,
    timerange: { start: WINDOW_START + 17_000, end: WINDOW_END - 23_000 },
  };

  /** What `@expr/timeseries_query` asks for: every measure per 5m bucket and service. */
  const TIMESERIES = structuredQueryToNode({
    select: ['_time_bucket', 'ServiceName', ...MEASURES],
    from: 'spans',
    group_by: ['_time_bucket', 'ServiceName'],
    order_by: { by: { _time_bucket: 'asc', ServiceName: 'asc' } },
  });

  /** The names `select` per 5m bucket and service, ordered by both. */
  const bucketed = (select: string[]) =>
    structuredQueryToNode({
      select: ['_time_bucket', 'ServiceName', ...select],
      from: 'spans',
      group_by: ['_time_bucket', 'ServiceName'],
      order_by: { by: { _time_bucket: 'asc', ServiceName: 'asc' } },
    });

  it('reads the rollup for a 5m timeseries of declared measures and returns the raw rows', async () => {
    const read = await differential.compare(TIMESERIES, CONTEXT);
    expectRead(differential, routes(), read, exactPart);
    expect(read.routed.sql).not.toContain(`FROM ${source}`);
    expect(read.routed.uses.filter((use) => 'rollup' in use)).toEqual([
      {
        rollup: {
          table: target,
          name: differential.shapes.get(DECLARATION)!.stable,
          grainMs: MINUTE,
          owner: { declaration: DECLARATION, frame_id: 'views/spans' },
          edges: 'none',
        },
      },
    ]);
    expect(read.raw.rows).toHaveLength(24);
    // Some 5m buckets hold a slow error and some do not.
    expect(new Set(read.raw.rows.map((row) => row.SlowErrorCount === null))).toEqual(
      new Set([true, false]),
    );
    read.raw.rows.forEach((row, index) => {
      const want = Number(row.Latency);
      expect(Math.abs(Number(read.routed.rows[index]!.Latency) - want)).toBeLessThanOrEqual(
        want * 0.03,
      );
    });
  });

  it('reads the source table for a filter that reads an expression instead of a dimension name', async () => {
    const read = await differential.compare(TIMESERIES, {
      ...CONTEXT,
      filters: [{ expression: "ResourceAttributes['k8s.pod.name'] != 'checkout-2'" }],
    });
    expectRead(differential, untilCanonicalKeys(), read, exactPart);
  });

  it('reads inline aggregates over stored states', async () => {
    const inline = structuredQueryToNode({
      select: [
        '_time_bucket',
        'ServiceName',
        { as: { requests: 'count()' } },
        { as: { errors: "countIf(StatusCode = 'Error')" } },
        // Both expressions read the stored `Errors` state through equivalent definitions.
        { as: { failures: 'countIf(IsError)' } },
        { as: { swapped: "countIf('Error' = StatusCode)" } },
        { as: { total: 'sum(Duration)' } },
        { as: { slowest: `maxOrNullIf(Duration, ${SLOW_ERROR})` } },
        // Sketches compare apart: their names are among `APPROXIMATE`.
        { as: { Latency: 'quantile(0.9)(Duration)' } },
        {
          as: { SlowErrorPods: `uniqOrNullIf(ResourceAttributes['k8s.pod.name'], ${SLOW_ERROR})` },
        },
        { as: { spread: 'arraySum(mapValues(maxMap(map(StatusCode, Duration))))' } },
      ],
      from: 'spans',
      group_by: ['_time_bucket', 'ServiceName'],
      order_by: { by: { _time_bucket: 'asc', ServiceName: 'asc' } },
    });
    const read = await differential.compare(inline, CONTEXT);
    expect(read.raw.rows).toHaveLength(24);
    expectRead(differential, routes(), read, exactPart);
    expectRead(differential, routes('both'), await differential.compare(inline, EDGES), exactPart);
  });

  it.each([
    // The rollup stores the state of `count()`; ClickHouse names the item after its text,
    // which a rollup read would change.
    { item: 'toFloat64(count())', intent: readsRaw('output_name'), key: 'toFloat64(count())' },
    { item: 'count() / 60', intent: readsRaw('output_name'), key: 'divide(count(), 60)' },
    // No stored column holds a minimum.
    { item: 'min(Duration)', intent: readsRaw('measure'), key: 'min(Duration)' },
  ])('keeps the column name of the unaliased item $item', async ({ item, intent, key }) => {
    const query = structuredQueryToNode({
      select: ['ServiceName', item],
      from: 'spans',
      group_by: ['ServiceName'],
      order_by: { by: { ServiceName: 'asc' } },
    });
    const read = await differential.compare(query, CONTEXT);
    expect(Object.keys(read.routed.rows[0]!)).toEqual(['ServiceName', key]);
    expectRead(differential, intent, read);
  });

  it('reads undeclared aggregate scalars whose states the rollup stores', async () => {
    // The rollup declares neither scalar; `Failures` reads the stored state of `Errors`.
    const stored = await differential.compare(bucketed(['Failures', 'FailureShare']), CONTEXT);
    expect(stored.raw.rows).toHaveLength(24);
    expectRead(differential, routes(), stored);
    expectRead(
      differential,
      routes('both'),
      await differential.compare(bucketed(['Failures', 'FailureShare']), EDGES),
    );
    // No stored column holds the state of the timeout count.
    const unstored = await differential.compare(bucketed(['Timeouts']), CONTEXT);
    expectRead(differential, readsRaw('measure'), unstored);
  });

  it.each([
    { start: WINDOW_START + 17_000, end: WINDOW_END, edges: 'start' },
    { start: WINDOW_START, end: WINDOW_END - 17_000, edges: 'end' },
    { start: WINDOW_START + 17_001, end: WINDOW_END - 17_001, edges: 'both' },
    { start: WINDOW_START + 59_999, end: WINDOW_START + 2 * MINUTE + 1, edges: 'both' },
  ] as const)(
    'merges raw edges and whole buckets for $start to $end',
    async ({ start, end, edges }) => {
      const context = { ...CONTEXT, timerange: { start, end } };
      const sketch = structuredQueryToNode({
        select: [
          '_time_bucket',
          'ServiceName',
          { as: { Latency: 'quantileDD(0.01, 0.9)(Duration)' } },
        ],
        from: 'spans',
        group_by: ['_time_bucket', 'ServiceName'],
        order_by: { by: { _time_bucket: 'asc', ServiceName: 'asc' } },
      });
      const [read, raw] = await Promise.all([
        differential.compare(TIMESERIES, context),
        differential.raw.read(sketch, context),
      ]);
      expect(read.raw.rows.length).toBeGreaterThan(0);
      expectRead(differential, routes(edges), read, exactPart);
      expect(read.routed.sql).toContain(`FROM ${source}`);
      // The rollup stores the sketch that the raw edges compute: quantile() interpolates otherwise.
      expect(read.routed.rows.map((row) => row.Latency)).toEqual(
        raw.rows.map((row) => row.Latency),
      );
    },
  );

  it.each([
    'SELECT ServiceName, Requests AS n, MeanDuration AS mean FROM spans GROUP BY ServiceName HAVING n > 0 ORDER BY n DESC, ServiceName LIMIT 1 OFFSET 1',
    'SELECT DISTINCT ServiceName FROM spans ORDER BY ServiceName',
    "SELECT Requests AS n, MeanDuration AS mean FROM spans WHERE ServiceName = 'absent'",
  ])('applies final clauses after merging edge states: %s', async (sql) => {
    const read = await differential.compare(clickhouseDialect.parseOrThrow(q.uncached, sql), EDGES);
    expectRead(differential, routes('both'), read);
  });

  it.each([
    'SELECT ServiceName, count() AS n, avg(Duration) AS mean FROM spans GROUP BY ServiceName HAVING n > 0 ORDER BY n DESC, ServiceName LIMIT 1 OFFSET 1',
    "SELECT count() AS n, avg(Duration) AS mean FROM spans WHERE ServiceName = 'absent'",
  ])('applies final clauses to inline aggregates after merging edge states: %s', async (sql) => {
    const read = await differential.compare(clickhouseDialect.parseOrThrow(q.uncached, sql), EDGES);
    expectRead(differential, routes('both'), read);
  });

  it.each([
    {
      sql: 'SELECT ServiceName, Requests FROM spans GROUP BY ServiceName ORDER BY ServiceName',
      filters: [],
    },
    { sql: 'SELECT Requests FROM spans', filters: [] },
    { sql: "SELECT Requests FROM spans WHERE Pod = 'checkout-1'", filters: [] },
    { sql: "SELECT Requests FROM spans WHERE Pod = 'absent'", filters: [] },
    {
      sql: 'SELECT ServiceName, Requests FROM spans GROUP BY ServiceName ORDER BY ServiceName',
      filters: CONTEXT.filters!,
    },
    {
      sql: 'SELECT ServiceName FROM spans GROUP BY ServiceName HAVING MeanDuration > 0 ORDER BY Requests DESC, ServiceName',
      filters: [],
    },
  ])('reads only the demanded columns for $sql with filters=$filters', async ({ sql, filters }) => {
    const read = await differential.compare(clickhouseDialect.parseOrThrow(q.uncached, sql), {
      ...EDGES,
      filters,
    });
    expectRead(differential, routes('both'), read);
    const projection = read.routed.sql.split(` FROM ${target}`)[0]!.split('SELECT ').at(-1)!;
    expect(projection).not.toContain('Latency');
    expect(projection).not.toContain('LastDuration');
    if (!sql.includes('Pod') && filters.length === 0) {
      expect(projection).not.toContain('Pod');
      expect(read.routed.sql).not.toContain('ResourceAttributes');
    } else {
      expect(read.routed.sql).toContain("ResourceAttributes['k8s.pod.name']");
    }
  });
});

/**
 * A rollup declared with the `where` of the levels that read it, as a
 * detector's rollup is: a level conjunct equal to a stored conjunct holds for
 * every stored row, so the level reads the rollup without the conjunct's
 * names as dimensions.
 */
describe('rollup routing of a level that filters by the rollup where (ClickHouse integration)', () => {
  let client: ClickHouseClientLike;
  let source = '';
  let differential: RollupDifferential;

  beforeAll(async () => {
    client = createTestClient();
    source = uniqueTestPrefix('otel_stored_where');
    await client.command({
      query: `CREATE TABLE ${source} (
        Timestamp DateTime64(9, 'UTC'), ServiceName LowCardinality(String),
        StatusCode LowCardinality(String), Duration Float64,
        ResourceAttributes Map(LowCardinality(String), String)
      ) ENGINE = MergeTree ORDER BY (ServiceName, Timestamp)`,
    });
    const all = spans();
    differential = await RollupDifferential.create({
      client,
      source,
      frame: 'views/spans',
      cutoverMs: CUTOVER,
      backfillFromMs: WINDOW_START - 60 * MINUTE,
      insert: async (phase) => {
        await client.insert({
          table: source,
          values: all.filter((row) =>
            phase === 'before'
              ? row.Timestamp < timestamp(CUTOVER)
              : row.Timestamp >= timestamp(CUTOVER),
          ),
          format: 'JSONEachRow',
        });
      },
      files: {
        '@frames/views/spans.frame.json': {
          view: {
            tables: {
              spans: {
                table: {
                  from: source,
                  timestamp: 'Timestamp',
                  with: {
                    IsError: "StatusCode = 'Error'",
                    IsSlow: 'Duration > 200',
                    Requests: 'count()',
                    MeanDuration: 'avg(Duration)',
                  },
                },
              },
            },
          },
        },
        '@frames/views/spans/acceleration.resources.json': {
          resources: {
            slow_ok: {
              enabled: true,
              rollup: {
                from: 'spans',
                dimensions: ['ServiceName'],
                measures: ['Requests', 'MeanDuration'],
                where: 'IsSlow AND NOT IsError',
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
    if (source) {
      await client.command({ query: `DROP TABLE IF EXISTS ${source}` });
    }
    await client.close();
  });

  const SQL =
    'SELECT ServiceName, Requests, MeanDuration FROM spans WHERE IsSlow AND NOT IsError ' +
    'GROUP BY ServiceName ORDER BY ServiceName';

  it.each([
    ['aligned', WINDOW_START, WINDOW_END, 'none'],
    ['starting and ending inside a bucket', WINDOW_START + 17_000, WINDOW_END - 23_000, 'both'],
  ] as const)('returns the raw rows over a window %s', async (_label, start, end, edges) => {
    const read = await differential.compare(clickhouseDialect.parseOrThrow(q.uncached, SQL), {
      timerange: { start, end },
    });
    expect(read.raw.rows).toHaveLength(2);
    expectRead(differential, routes(edges), read);
  });

  it('reads the source table for a level that filters by only part of the stored where', async () => {
    const read = await differential.compare(
      clickhouseDialect.parseOrThrow(
        q.uncached,
        'SELECT ServiceName, Requests FROM spans WHERE IsSlow GROUP BY ServiceName ORDER BY ServiceName',
      ),
      { timerange: { start: WINDOW_START, end: WINDOW_END } },
    );
    expectRead(differential, readsRaw('rollup_filter'), read);
  });
});
