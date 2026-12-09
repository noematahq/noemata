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
  type RollupIntent,
} from '../../testing/rollup_differential.ts';
import { uniqueTestPrefix } from '../../testing/unique_test_prefix.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';

const MINUTE = 60_000;
/** Query window aligned to 5-minute bucket boundaries. */
const WINDOW_START = Date.UTC(2026, 0, 1, 0, 0, 0);
const WINDOW_END = WINDOW_START + 30 * MINUTE;

const SCALARS = {
  Pod: "ResourceAttributes['k8s.pod.name']",
  Route: "SpanAttributes['http.route']",
  IsError: "StatusCode = 'Error'",
  Requests: 'count()',
};

/**
 * Levels that write an expression a rollup stores under a name, or repeat a
 * conjunct every stored row holds, read the rollup and return the rows of the
 * raw read, with whole buckets and with raw rows at both window ends. The
 * source holds spans without a route and without a size, which the rollup
 * `slow` does not keep or stores as `HasSize = 0`, so a raw arm that did not
 * apply the rollup's `where` would return other rows.
 */
describe('rollup row expressions (ClickHouse integration)', () => {
  let client: ClickHouseClientLike;
  let source = '';
  let differential: RollupDifferential;

  beforeAll(async () => {
    client = createTestClient();
    source = uniqueTestPrefix('otel_row_expression_source');
    await client.command({
      query: `CREATE TABLE ${source} (
        Timestamp DateTime64(9, 'UTC'), ServiceName LowCardinality(String),
        StatusCode LowCardinality(String), Duration Float64, Size Nullable(Float64),
        ResourceAttributes Map(LowCardinality(String), String),
        SpanAttributes Map(LowCardinality(String), String)
      ) ENGINE = MergeTree ORDER BY (ServiceName, Timestamp)`,
    });
    const rows: Record<string, unknown>[] = [];
    for (
      let at = WINDOW_START - 5 * MINUTE, k = 0;
      at < WINDOW_END + 5 * MINUTE;
      at += 7_000, k++
    ) {
      rows.push({
        Timestamp: new Date(at).toISOString().replace('T', ' ').replace('Z', ''),
        ServiceName: k % 3 === 0 ? 'cart' : 'checkout',
        StatusCode: k % 5 === 0 ? 'Error' : 'Ok',
        Duration: (k * 37) % 400,
        Size: k % 4 === 0 ? null : (k * 13) % 50,
        ResourceAttributes: { 'k8s.pod.name': `pod-${k % 4}` },
        SpanAttributes: k % 7 === 0 ? {} : { 'http.route': `/r${k % 2}` },
      });
    }
    differential = await RollupDifferential.create({
      client,
      source,
      frame: 'views/spans',
      cutoverMs: 0,
      backfillFromMs: 0,
      insert: async (phase) => {
        if (phase === 'after') {
          await client.insert({ table: source, values: rows, format: 'JSONEachRow' });
        }
      },
      files: {
        '@frames/views/spans.frame.json': {
          view: {
            tables: {
              spans: { table: { from: source, timestamp: 'Timestamp', with: SCALARS } },
            },
          },
        },
        '@frames/views/spans/acceleration.resources.json': {
          resources: {
            slow: {
              enabled: true,
              rollup: {
                from: 'spans',
                dimensions: [
                  'ServiceName',
                  'Pod',
                  { as: { Slow: 'Duration >= 200', HasSize: 'Size IS NOT NULL' } },
                ],
                measures: ['Requests', { as: { Total: 'sum(Duration)' } }],
                where: "Route != ''",
                variants: { '1m': { grain: '1m' } },
              },
            },
            errors: {
              enabled: true,
              rollup: {
                from: 'spans',
                dimensions: ['ServiceName', 'StatusCode'],
                measures: ['Requests'],
                where: 'IsError',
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

  const ALIGNED: DBQueryContext = {
    timerange: { start: WINDOW_START, end: WINDOW_END },
    resolution: { interval: { value: 5, unit: 'minutes' } },
    interval: { value: 5, unit: 'minutes' },
  };
  const EDGED: DBQueryContext = {
    ...ALIGNED,
    timerange: { start: WINDOW_START + 17_000, end: WINDOW_END - 23_000 },
  };

  /** Requests per 5-minute bucket and service for the rows that `where` keeps. */
  const perService = (where: string) =>
    `SELECT _time_bucket, ServiceName, Requests FROM spans WHERE ${where} ` +
    'GROUP BY _time_bucket, ServiceName ORDER BY _time_bucket, ServiceName';

  it.each<[string, string, boolean]>([
    [
      'a filter by the definition of a dimension under as',
      perService("Duration >= 200 AND Route != ''"),
      true,
    ],
    [
      'an IS NOT NULL filter that a dimension under as stores',
      perService("Size IS NOT NULL AND Route != ''"),
      true,
    ],
    ['the stored where repeated', perService("Route != ''"), true],
    [
      'the stored where in another spelling',
      perService("SpanAttributes['http.route'] != ''"),
      true,
    ],
    [
      'a group by the definition of a dimension',
      "SELECT ResourceAttributes['k8s.pod.name'] AS pod, Requests FROM spans WHERE Route != '' " +
        "GROUP BY ResourceAttributes['k8s.pod.name'] ORDER BY pod",
      true,
    ],
    [
      'a group by an alias whose item is the definition of a dimension',
      "SELECT ResourceAttributes['k8s.pod.name'] AS pod, Requests FROM spans WHERE Route != '' " +
        'GROUP BY pod ORDER BY pod',
      true,
    ],
    [
      'an inline call beside a filter by the definition of a dimension',
      "SELECT ServiceName, sum(Duration) AS total FROM spans WHERE Duration >= 200 AND Route != '' " +
        'GROUP BY ServiceName ORDER BY ServiceName',
      true,
    ],
    [
      'a stored where written by a scalar name, held by its definition',
      perService("StatusCode = 'Error'"),
      true,
    ],
    ['a filter no dimension defines', perService("Duration >= 100 AND Route != ''"), false],
  ])('returns the raw rows for %s', async (_, sql, routed) => {
    for (const [context, edges] of [
      [ALIGNED, 'none'],
      [EDGED, 'both'],
    ] as const) {
      const result = await differential.compare(
        clickhouseDialect.parseOrThrow(q.uncached, sql),
        context,
      );
      expect(result.raw.rows.length).toBeGreaterThan(1);
      const intent: RollupIntent = routed ? routes(edges) : readsRaw('dimension');
      expectRead(differential, intent, result);
    }
  });
});
