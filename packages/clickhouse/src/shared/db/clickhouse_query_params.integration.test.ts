import { afterAll, expect, it } from 'vitest';
import { createTestConnection } from '../testing/test_client.ts';
import { clickhouseQueryParams } from './clickhouse_query_params.ts';
import { executeWithExternalTables } from './execute_with_external_tables.ts';

const controller = new AbortController();
afterAll(() => controller.abort());

it('sends a negative zero parameter with its sign', async () => {
  const sql = 'SELECT 1 / {z:Float64} AS negative, 1 / {p:Float64} AS positive';
  const result = await executeWithExternalTables(
    {
      query: sql,
      query_params: clickhouseQueryParams({ z: -0, p: 0 }, sql),
      signal: controller.signal,
    },
    [],
    createTestConnection(),
    { text: sql, executed: sql },
    { work: { kind: 'panel' } },
  );
  expect(result.toRecords()).toEqual([{ negative: -Infinity, positive: Infinity }]);
});

it('sends a float array containing negative zero as array text', async () => {
  const sql = 'SELECT arrayMap(x -> 1 / x, {list:Array(Float64)}) AS r';
  const result = await executeWithExternalTables(
    {
      query: sql,
      query_params: clickhouseQueryParams({ list: [1, -0] }, sql),
      signal: controller.signal,
    },
    [],
    createTestConnection(),
    { text: sql, executed: sql },
    { work: { kind: 'panel' } },
  );
  expect([...(result.toRecords()[0]!.r as Float64Array)]).toEqual([1, -Infinity]);
});

it('preserves negative zero in float arrays and sends 0 for an integer placeholder', async () => {
  const sql =
    'SELECT toString(arrayMap(x -> 1 / x, {n:Array(Nullable(Float64))})) AS nullable, toString(arrayMap(x -> 1 / x, {i:Array(Float64)})) AS infinite, {u:UInt32} AS unsigned';
  const result = await executeWithExternalTables(
    {
      query: sql,
      query_params: clickhouseQueryParams({ n: [-0, null], i: [-0, Infinity], u: -0 }, sql),
      signal: controller.signal,
    },
    [],
    createTestConnection(),
    { text: sql, executed: sql },
    { work: { kind: 'panel' } },
  );
  expect(result.toRecords()).toEqual([
    { nullable: '[-inf,NULL]', infinite: '[-inf,0]', unsigned: 0 },
  ]);
});
