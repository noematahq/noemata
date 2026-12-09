import { afterAll, beforeAll, expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { UTC } from '@noemata/sql/query_literals.ts';
import { q, type QueryIntervalUnit } from '@noemata/sql/query_node.ts';
import { createTestClient } from '../testing/test_client.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';

let client: ClickHouseClientLike;
const lifetime = new AbortController();
beforeAll(() => {
  client = createTestClient();
});
afterAll(async () => {
  lifetime.abort();
  await client.close();
});

const UNITS: readonly QueryIntervalUnit[] = [
  'second',
  'minute',
  'hour',
  'day',
  'week',
  'month',
  'year',
];
const COUNTS = [1, 2, 3, 7, 15];

/** The `_time_bucket` SQL over the column `t` with `interval` as its interval. */
function bucketSQL(interval: ReturnType<typeof q.uncached.interval>): string {
  const bucket = q.uncached.timeBucket(q.uncached.ident('t'), interval, UTC);
  return clickhouseDialect.render(bucket.lower(clickhouseDialect.context, q.uncached)).sql;
}

/** A digest of the buckets of 200,000 timestamps over about fifty years. */
async function digest(bucket: string, parameters: Record<string, number>): Promise<unknown> {
  const response = await client.query({
    query: `SELECT groupBitXor(cityHash64(${bucket})) AS digest, min(${bucket}) AS first
      FROM (SELECT toDateTime64('2023-12-25 00:00:00', 3, 'UTC') + toIntervalSecond(number * 7919) AS t
        FROM numbers(200000))`,
    query_params: parameters,
    format: 'JSONEachRow',
    abort_signal: lifetime.signal,
  });
  return response.json();
}

it('buckets on the same boundaries with the count as a placeholder as with a literal count', async () => {
  const placeholder = (unit: QueryIntervalUnit) =>
    bucketSQL(q.uncached.intervalPlaceholder('_time_bucket_count', unit));
  expect(placeholder('minute')).toBe(
    "toDateTime64(toStartOfInterval(t, INTERVAL {_time_bucket_count:UInt32} MINUTE, 'UTC'), 3, 'UTC')",
  );
  const differ: string[] = [];
  for (const unit of UNITS) {
    for (const count of COUNTS) {
      const literal = await digest(bucketSQL(q.uncached.interval(count, unit)), {});
      const bound = await digest(placeholder(unit), { _time_bucket_count: count });
      if (JSON.stringify(literal) !== JSON.stringify(bound)) {
        differ.push(`${count} ${unit}`);
      }
    }
  }
  expect(differ).toEqual([]);
}, 120_000);
