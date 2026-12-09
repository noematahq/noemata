import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { queryInterval } from '@noemata/sql/query_interval.ts';
import { q } from '@noemata/sql/query_node.ts';
import type { QueryNode } from '@noemata/sql/query_node.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { windowMacro } from '@noemata/frames/shared/db/window_macro.ts';
import { getBucketSize } from '@noemata/std/timerange/timerange_utils.ts';
import { createTestClient } from '../testing/test_client.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';

function uniqueSuffix() {
  return `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

/** Unix seconds for a UTC wall-clock instant (TZ-unambiguous across backends). */
function utcSeconds(year: number, month: number, day: number, hour = 0): number {
  return Date.UTC(year, month - 1, day, hour) / 1000;
}

/**
 * Integration tests for `clickhouseDialect.render`. The unit tests assert SQL
 * text; these assert that the rendered SQL — dialect placeholders,
 * quoted identifiers, and lowered macros — is accepted by a real
 * ClickHouse engine and returns the expected rows.
 */
describe('clickhouseDialect.render (ClickHouse integration)', () => {
  let client: ClickHouseClientLike;
  const tablesToCleanup: string[] = [];

  beforeAll(() => {
    client = createTestClient();
  });

  afterEach(async () => {
    for (const table of tablesToCleanup) {
      await client.command({ query: `DROP TABLE IF EXISTS ${table}` });
    }
    tablesToCleanup.length = 0;
  });

  afterAll(async () => {
    await client.close();
  });

  async function createTable(name: string, schema: string): Promise<string> {
    const fullName = `${name}_${uniqueSuffix()}`;
    tablesToCleanup.push(fullName);
    await client.command({
      query: `CREATE TABLE ${fullName} (${schema}) ENGINE = MergeTree ORDER BY tuple()`,
    });
    return fullName;
  }

  async function insertRows(table: string, values: Record<string, unknown>[]): Promise<void> {
    await client.insert({ table, values, format: 'JSONEachRow' });
  }

  async function run(node: QueryNode): Promise<Record<string, unknown>[]> {
    const compiled = clickhouseDialect.render(node);
    const result = await client.query({
      query: compiled.sql,
      query_params: compiled.parameters,
      format: 'JSONEachRow',
    });
    return (await result.json()) as Record<string, unknown>[];
  }

  it('binds parameters and quotes identifiers', async () => {
    const table = await createTable('spans', 'ServiceName String, Duration UInt64');
    await insertRows(table, [
      { ServiceName: 'web', Duration: 50 },
      { ServiceName: 'api', Duration: 800 },
    ]);

    const node = q.uncached.select({
      items: [
        q.uncached.aliasedSelectItem(
          q.uncached.selectItem(q.uncached.ident('ServiceName')),
          q.uncached.unqualifiedIdentifier('svc'),
        ),
      ],
      from: q.uncached.ident(table),
      where: q.uncached.binary(
        q.uncached.ident('Duration'),
        { greater_than: {} },
        q.uncached.param('min', 100, 'uint32'),
      ),
      order_by: [q.uncached.sort(q.uncached.ident('svc'))],
    });

    expect(await run(node)).toEqual([{ svc: 'api' }]);
  });

  it('binds an array-typed parameter through raw dialect SQL', async () => {
    const table = await createTable('spans', 'ServiceName String');
    await insertRows(table, [
      { ServiceName: 'web' },
      { ServiceName: 'api' },
      { ServiceName: 'db' },
    ]);

    const node = q.uncached.select({
      items: [
        q.uncached.aliasedSelectItem(
          q.uncached.selectItem(q.uncached.ident('ServiceName')),
          q.uncached.unqualifiedIdentifier('svc'),
        ),
      ],
      from: q.uncached.ident(table),
      where: q.uncached.call('has', [
        q.uncached.syntax.expression({
          sql: '{names:Array(String)}',
          parameters: { names: ['web', 'db'] },
        }),
        q.uncached.ident('ServiceName'),
      ]),
      order_by: [q.uncached.sort(q.uncached.ident('svc'))],
    });

    expect(await run(node)).toEqual([{ svc: 'db' }, { svc: 'web' }]);
  });

  it('time_bucket aligns to calendar months, not fixed 30-day windows (regression)', async () => {
    const table = await createTable('events', 'Timestamp DateTime, V Int32');
    // Two rows one day apart but in different calendar months. Calendar-month
    // bucketing yields two buckets; fixed 30-day-from-epoch windows would
    // collapse them into one.
    await insertRows(table, [
      { Timestamp: utcSeconds(2024, 1, 31, 12), V: 1 },
      { Timestamp: utcSeconds(2024, 2, 1, 12), V: 1 },
    ]);

    // A one-year range at low resolution snaps the bucket to 1 month.
    const interval = getBucketSize(Date.UTC(2024, 0, 1), Date.UTC(2025, 0, 1), 'low');
    const bucket = q.uncached.timeBucket(
      q.uncached.ident('Timestamp'),
      queryInterval(interval),
      q.uncached.string('UTC'),
    );
    const node = q.uncached.select({
      items: [
        q.uncached.aliasedSelectItem(
          q.uncached.selectItem(bucket),
          q.uncached.unqualifiedIdentifier('bucket'),
        ),
        q.uncached.aliasedSelectItem(
          q.uncached.selectItem(q.uncached.syntax.expression('toInt32(count())')),
          q.uncached.unqualifiedIdentifier('c'),
        ),
      ],
      from: q.uncached.ident(table),
      group_by: [q.uncached.ident('bucket')],
      order_by: [q.uncached.sort(q.uncached.ident('bucket'))],
    });

    expect(await run(node)).toEqual([
      { bucket: '2024-01-01 00:00:00.000', c: 1 },
      { bucket: '2024-02-01 00:00:00.000', c: 1 },
    ]);
  });

  it('timerange macro filters by its window bounds', async () => {
    const table = await createTable('events', 'Timestamp DateTime, V Int32');
    await insertRows(table, [
      { Timestamp: utcSeconds(2024, 1, 1), V: 1 }, // before window
      { Timestamp: utcSeconds(2024, 6, 1), V: 2 }, // inside window
      { Timestamp: utcSeconds(2025, 1, 1), V: 3 }, // after window (end is exclusive)
    ]);

    const window = { start: Date.UTC(2024, 2, 1), end: Date.UTC(2025, 0, 1) };
    const node = q.uncached.select({
      items: [
        q.uncached.aliasedSelectItem(
          q.uncached.selectItem(q.uncached.ident('V')),
          q.uncached.unqualifiedIdentifier('v'),
        ),
      ],
      from: q.uncached.ident(table),
      where: windowMacro(q.uncached.ident('Timestamp'), window),
      order_by: [q.uncached.sort(q.uncached.ident('v'))],
    });

    expect(await run(node)).toEqual([{ v: 2 }]);
  });
});
