import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { float64, int32, int64, int8, uint8 } from '@uwdata/flechette';
import { q } from '@noemata/sql/query_node.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { isInMemoryPlan } from '@noemata/sql/plan/query_plan.ts';
import { executeInMemoryPlan } from '@noemata/frames/shared/db/execute_in_memory_plan.ts';
import { inMemorySchemas } from '@noemata/frames/shared/db/in_memory_schema.ts';
import { Table } from '@noemata/table/table.ts';
import { createTestClient, createTestConnection } from '../testing/test_client.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';
import { dataTableToClickHouseExternal } from './clickhouse_external_table.ts';
import { executeWithExternalTables } from './execute_with_external_tables.ts';

const data = Table.fromArrays(
  {
    id: [1, 2, 3, 4, 5, 6, 7],
    u8: [7, 200, 0, 9, null, 3, 250],
    i8: [-7, 3, 5, -128, 4, 1, -1],
    i32: [1000, -1000, 7, 0, null, 3, 42],
    // 1e17 and the fraction separate ClickHouse's `a - trunc(a / b) * b`
    // from `fmod`.
    f: [7.5, -7.5, 0, 1e21, null, 1e17, 123456789.987],
    big: [9007199254740993n, -3n, 7n, 0n, null, 1n, -1n],
    neg: [-1, -1, -1, -1, -1, -1, -1],
  },
  {
    types: {
      id: int32(),
      u8: uint8(),
      i8: int8(),
      i32: int32(),
      f: float64(),
      big: int64(),
      neg: int8(),
    },
  },
);

describe('divide and modulo match ClickHouse', () => {
  let client: ClickHouseClientLike;
  const controller = new AbortController();
  beforeAll(() => {
    client = createTestClient();
  });
  afterAll(async () => {
    controller.abort();
    await client.close();
  });

  async function both(sql: string) {
    const tables = new Map([['ext', data]]);
    const { plan, parameters } = planInMemoryQuery(
      clickhouseDialect.parseOrThrow(q.uncached, sql),
      inMemorySchemas(tables),
      {},
      clickhouseDialect,
    );
    if (!isInMemoryPlan(plan)) {
      throw new Error(plan.remote.reason);
    }
    const local = executeInMemoryPlan(plan.in_memory, tables, { parameters, program: null });
    const remote = await executeWithExternalTables(
      { query: sql, signal: controller.signal },
      [dataTableToClickHouseExternal('ext', data)],
      createTestConnection(),
      { text: sql, executed: sql },
      { work: { kind: 'panel' } },
    );
    return { local, remote };
  }

  it.each([
    // Integer operands divide as Float64: 7 / 2 is 3.5, and a zero divisor
    // gives the IEEE infinities and NaN rather than an error.
    'SELECT id, u8 / 2 AS q FROM ext ORDER BY id',
    'SELECT id, i8 / i32 AS q FROM ext ORDER BY id',
    'SELECT id, f / u8 AS q FROM ext ORDER BY id',
    'SELECT id, big / 3 AS q FROM ext ORDER BY id',
    'SELECT id, divide(i32, 4) AS q FROM ext ORDER BY id',
    // The remainder keeps the dividend's sign and takes the divisor's width.
    'SELECT id, i8 % 3 AS r FROM ext ORDER BY id',
    'SELECT id, u8 % u8 AS r FROM ext WHERE u8 > 0 ORDER BY id',
    'SELECT id, i32 % i8 AS r FROM ext ORDER BY id',
    'SELECT id, f % 2 AS r FROM ext ORDER BY id',
    'SELECT id, f % 3 AS r FROM ext ORDER BY id',
    'SELECT id, f % 0.1 AS r FROM ext ORDER BY id',
    'SELECT id, i32 % neg AS r FROM ext ORDER BY id',
    'SELECT id, modulo(big, 4) AS r FROM ext ORDER BY id',
    'SELECT id, i8 % u8 AS r FROM ext WHERE u8 > 0 ORDER BY id',
  ])('%s', async (sql) => {
    const { local, remote } = await both(sql);
    expect(local.toRecords()).toEqual(remote.toRecords());
    expect(local.toArrow().schema.fields.map(({ type, nullable }) => ({ type, nullable }))).toEqual(
      remote.toArrow().schema.fields.map(({ type, nullable }) => ({ type, nullable })),
    );
  });

  it.each([
    ['by zero', 'SELECT id, u8 % u8 AS r FROM ext ORDER BY id', /Division by zero/],
    [
      'of the minimal signed number by minus one',
      'SELECT id, i8 % neg AS r FROM ext ORDER BY id',
      /minimal signed number by minus one/,
    ],
  ])('an integer remainder %s fails on both paths', async (_name, sql, message) => {
    await expect(both(sql)).rejects.toThrow(message);
    const tables = new Map([['ext', data]]);
    const { plan, parameters } = planInMemoryQuery(
      clickhouseDialect.parseOrThrow(q.uncached, sql),
      inMemorySchemas(tables),
      {},
      clickhouseDialect,
    );
    if (!isInMemoryPlan(plan)) {
      throw new Error(plan.remote.reason);
    }
    expect(() =>
      executeInMemoryPlan(plan.in_memory, tables, { parameters, program: null }),
    ).toThrow(message);
  });

  it('a remainder over mixed signedness with a wide unsigned side stays remote', () => {
    const tables = new Map([['ext', data]]);
    const { plan } = planInMemoryQuery(
      clickhouseDialect.parseOrThrow(q.uncached, 'SELECT id, big % 3 AS r FROM ext'),
      inMemorySchemas(tables),
      {},
      clickhouseDialect,
    );
    expect(isInMemoryPlan(plan)).toBe(true);
    const { plan: mixed } = planInMemoryQuery(
      clickhouseDialect.parseOrThrow(q.uncached, 'SELECT id, toUInt64(u8) % i8 AS r FROM ext'),
      inMemorySchemas(tables),
      {},
      clickhouseDialect,
    );
    expect(isInMemoryPlan(mixed)).toBe(false);
  });
});
