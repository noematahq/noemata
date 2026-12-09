import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestClient } from '../../testing/test_client.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';

let client: ClickHouseClientLike;

beforeAll(() => {
  client = createTestClient();
});

afterAll(async () => {
  await client.close();
});

describe('a function ClickHouse marks deterministic (ClickHouse behavior)', () => {
  it('counts runningConcurrency within each block', async () => {
    const concurrency = async (settings: string) =>
      (
        await (
          await client.query({
            query:
              'SELECT groupArray(c) AS c FROM (SELECT runningConcurrency(s, e) AS c FROM ' +
              `(SELECT toDateTime(number) AS s, toDateTime(number + 3) AS e FROM numbers(6))${settings})`,
            format: 'JSONEachRow',
          })
        ).json<{ c: number[] }>()
      )[0]!.c;
    expect({
      oneBlock: await concurrency(''),
      blocksOfTwo: await concurrency(' SETTINGS max_block_size = 2'),
    }).toEqual({ oneBlock: [1, 2, 3, 3, 3, 3], blocksOfTwo: [1, 2, 1, 2, 1, 2] });
  });
});
