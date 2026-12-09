import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';
import { createTestClient } from '../../testing/test_client.ts';
import { parameterizedViewOf } from '../../testing/clickhouse_view_fixtures.ts';
import { renderRollupBackfillDays } from './rollup_ddl.ts';
import { clickhouseRollupShape, type ClickHouseRollupShape } from './rollup_shape.ts';

const DAY = 86_400_000;
const JAN_1 = Date.UTC(2026, 0, 1);

/** A rollup of `table`, whose `Timestamp` column has the time zone `zone`. */
async function zonedRollup(
  client: ClickHouseClientLike,
  table: string,
  zone: string,
  retention?: string,
): Promise<ClickHouseRollupShape> {
  await client.command({
    query: `CREATE TABLE ${table} (ServiceName String, Timestamp DateTime64(3, '${zone}'))
      ENGINE = MergeTree PARTITION BY toDate(Timestamp) ORDER BY Timestamp`,
  });
  const view = parameterizedViewOf({
    spans: {
      table,
      timestamp: q.cached.syntax.expression('Timestamp'),
      scalars: new Map([['Requests', { title: 'Requests', expression: 'count()' }]]),
    },
  });
  const result = clickhouseRollupShape({
    namespace: 'noemata_test',
    name: 'by_service',
    rollup: {
      grain: '1h',
      dimensions: ['ServiceName'],
      measures: ['Requests'],
      ...(retention !== undefined && { retention }),
    },
    table: view.relations.get('spans')!,
  });
  if ('refused' in result) {
    throw new Error(result.refused.join('\n'));
  }
  return result.shape;
}

/** Inserts one row per UTC instant in `at`. */
async function insertAt(client: ClickHouseClientLike, table: string, at: readonly number[]) {
  await client.command({
    query:
      `INSERT INTO ${table} VALUES ` +
      at.map((ms) => `('checkout', fromUnixTimestamp64Milli(toInt64(${ms}), 'UTC'))`).join(', '),
  });
}

describe('renderRollupBackfillDays (ClickHouse integration)', () => {
  let client: ClickHouseClientLike;
  const tables: string[] = [];
  const table = (name: string) => {
    const unique = `${name}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    tables.push(unique);
    return unique;
  };

  beforeAll(() => {
    client = createTestClient({ sessionId: 'rollup_backfill_days' });
  });

  afterAll(async () => {
    await Promise.all(
      tables.map((name) => client.command({ query: `DROP TABLE IF EXISTS ${name}` })),
    );
    await client.close();
  });

  const days = async (shape: ClickHouseRollupShape, toMs: number, nowMs = toMs) => {
    const rows = await (
      await client.query({
        query: renderRollupBackfillDays(shape, null).sql({ toMs, nowMs }),
        format: 'JSONEachRow',
      })
    ).json<{ from_ms: string | number }>();
    return rows.map((row) => new Date(Number(row.from_ms)).toISOString()).sort();
  };

  // Both Asia/Tokyo times below fall on 2026-01-02 in Tokyo, and on two UTC days.
  const sparse = [JAN_1 + 16 * 3_600_000, JAN_1 + DAY + 14 * 3_600_000, JAN_1 + 4 * DAY];

  it.each(['Asia/Tokyo', 'America/Los_Angeles', 'Pacific/Kiritimati', 'Pacific/Pago_Pago', 'UTC'])(
    'lists each UTC day that holds rows of a %s column',
    async (zone) => {
      const source = table('backfill_days');
      const shape = await zonedRollup(client, source, zone);
      await insertAt(client, source, sparse);
      expect(await days(shape, JAN_1 + 6 * DAY)).toEqual([
        '2026-01-01T00:00:00.000Z',
        '2026-01-02T00:00:00.000Z',
        '2026-01-05T00:00:00.000Z',
      ]);
    },
  );

  it('starts the oldest listed day at the retention bound', async () => {
    const source = table('backfill_days_retention');
    const shape = await zonedRollup(client, source, 'Asia/Tokyo', '4d');
    await insertAt(client, source, sparse);
    // The retention bound is 2026-01-02 06:00 UTC: the 2026-01-01 row is out of range.
    expect(await days(shape, JAN_1 + 5 * DAY + 6 * 3_600_000)).toEqual([
      '2026-01-02T06:00:00.000Z',
      '2026-01-05T00:00:00.000Z',
    ]);
  });
});
