import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DBQueryContext } from '@noemata/frames/shared/db/frame_runtime.ts';
import { structuredQueryToNode } from '@noemata/sql/structured_query_to_node.ts';
import { createTestClient } from '../../testing/test_client.ts';
import {
  expectRead,
  readsRaw,
  RollupDifferential,
  routes,
  untilCanonicalKeys,
  type RollupIntent,
} from '../../testing/rollup_differential.ts';
import { uniqueTestPrefix } from '../../testing/unique_test_prefix.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';

const MINUTE = 60_000;
/** Query window aligned to 5-minute bucket boundaries. */
const WINDOW_START = Date.UTC(2026, 0, 1, 0, 0, 0);
const WINDOW_END = WINDOW_START + 30 * MINUTE;

/**
 * View tables that extend the declaring table `spans` and reach its rollup
 * declaration: a level reads the rollup when the names it reads are the
 * rollup's and the conjuncts its table adds read only dimensions.
 */
describe('reading a rollup from other view tables (ClickHouse integration)', () => {
  let client: ClickHouseClientLike;
  let source = '';
  let differential: RollupDifferential;

  beforeAll(async () => {
    client = createTestClient();
    source = uniqueTestPrefix('otel_cross_view_source');
    await client.command({
      query: `CREATE TABLE ${source} (
        Timestamp DateTime64(9, 'UTC'), ServiceName LowCardinality(String),
        StatusCode LowCardinality(String), Duration Float64
      ) ENGINE = MergeTree ORDER BY (ServiceName, Timestamp)`,
    });
    const services = ['Cart', 'cart', 'CHECKOUT', 'checkout', ''];
    const rows: Record<string, unknown>[] = [];
    for (let at = WINDOW_START, k = 0; at < WINDOW_END; at += 10_000, k++) {
      rows.push({
        Timestamp: new Date(at).toISOString().replace('T', ' ').replace('Z', ''),
        ServiceName: services[k % services.length],
        StatusCode: k % 3 === 0 ? 'Error' : 'Ok',
        Duration: (k * 37) % 400,
      });
    }
    differential = await RollupDifferential.create({
      client,
      source,
      frame: 'views/spans',
      // The materialized view fills the rollup from every row.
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
              spans: {
                table: {
                  from: source,
                  timestamp: 'Timestamp',
                  where: "ServiceName != ''",
                  with: {
                    ServiceName: 'lower(ServiceName)',
                    IsError: "StatusCode = 'Error'",
                    Requests: 'count()',
                    Errors: 'countIf(IsError)',
                  },
                },
              },
              // Adds a conjunct over a dimension.
              checkout: { table: { from: 'spans', where: "ServiceName = 'checkout'" } },
              // Names and spells its parts otherwise.
              renamed: {
                table: {
                  from: 'spans',
                  where: "Service = 'checkout'",
                  with: {
                    Service: 'lower(ServiceName)',
                    Failed: "'Error' = StatusCode",
                    Calls: 'count()',
                    Failures: 'countIf(Failed)',
                  },
                },
              },
              // Adds a conjunct over a column that no dimension stores.
              slow: { table: { from: 'spans', where: 'Duration > 100' } },
            },
          },
        },
        '@frames/views/spans/acceleration.resources.json': {
          resources: {
            by_error: {
              enabled: true,
              rollup: {
                from: 'spans',
                dimensions: ['ServiceName', 'IsError'],
                measures: ['Requests', 'Errors'],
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

  const CONTEXT: DBQueryContext = {
    timerange: { start: WINDOW_START, end: WINDOW_END },
    resolution: { interval: { value: 5, unit: 'minutes' } },
    interval: { value: 5, unit: 'minutes' },
  };

  /** `select` per 5-minute bucket and `groupBy` from the view table `from`. */
  const bucketed = (from: string, groupBy: string, select: string[]) =>
    structuredQueryToNode({
      select: ['_time_bucket', groupBy, ...select],
      from,
      group_by: ['_time_bucket', groupBy],
      order_by: { by: { _time_bucket: 'asc', [groupBy]: 'asc' } },
    });

  it.each<[string, string, string, string[], RollupIntent]>([
    [
      'a table that adds a conjunct over a dimension',
      'checkout',
      'ServiceName',
      ['Requests', 'Errors'],
      routes(),
    ],
    [
      // The canonical keys of `Service`, `Failed`, `Calls` and `Failures` are those of the rollup's names.
      'a table that names and spells its parts otherwise',
      'renamed',
      'Service',
      ['Calls', 'Failures'],
      untilCanonicalKeys('dimension'),
    ],
    [
      'a table that adds a conjunct over a column no dimension stores',
      'slow',
      'ServiceName',
      ['Requests'],
      readsRaw('rollup_filter'),
    ],
  ])('returns the raw rows for %s', async (_, from, groupBy, select, intent) => {
    const result = await differential.compare(bucketed(from, groupBy, select), CONTEXT);
    expect(result.raw.rows.length).toBeGreaterThan(1);
    expectRead(differential, intent, result);
  });

  it('keeps only the rows of the narrower table', async () => {
    const result = await differential.compare(
      bucketed('checkout', 'ServiceName', ['Requests']),
      CONTEXT,
    );
    expect(new Set(result.raw.rows.map((row) => row.ServiceName))).toEqual(new Set(['checkout']));
    expectRead(differential, routes(), result);
  });
});
