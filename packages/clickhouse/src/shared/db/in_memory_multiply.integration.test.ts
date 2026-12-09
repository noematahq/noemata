import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { float64, int32, int64, uint8 } from '@uwdata/flechette';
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
    id: [1, 2, 3, 4],
    // Small ints exercise UInt8 * UInt8 widening; the fourth row's nulls
    // exercise NULL propagation on both operands.
    u8_a: [3, 5, 200, null],
    u8_b: [4, 6, 200, 2],
    // 32-bit signed for a signed intermediate widening case.
    i32_a: [1000, -1000, 32767, null],
    i32_b: [3, 4, 2, 5],
    // Float × Int forces Float64 promotion.
    f: [1.5, 2.5, 0, null],
    // Int64 for the overflow-wrap case.
    big: [1000000n, 2000000n, 9000000000000000000n, null],
  },
  {
    types: {
      id: int32(),
      u8_a: uint8(),
      u8_b: uint8(),
      i32_a: int32(),
      i32_b: int32(),
      f: float64(),
      big: int64(),
    },
  },
);

describe('binary multiply matches ClickHouse', () => {
  let client: ClickHouseClientLike;
  const controller = new AbortController();
  beforeAll(() => {
    client = createTestClient();
  });
  afterAll(async () => {
    controller.abort();
    await client.close();
  });

  it.each([
    // UInt8 * UInt8 widens to UInt16 (200 * 200 = 40000, above the UInt8
    // max but within UInt16).
    'SELECT id, u8_a * u8_b AS p FROM ext ORDER BY id',
    // Int32 * Int32 widens (signed 32-bit intermediates go to 64 for the
    // product, matching CH).
    'SELECT id, i32_a * i32_b AS p FROM ext ORDER BY id',
    // Float × Int promotes to Float64.
    'SELECT id, f * i32_b AS p FROM ext ORDER BY id',
    // Int64 * Int64 stays 64-bit and wraps on overflow — verify the wrap
    // is identical to CH's own two's-complement arithmetic.
    'SELECT id, big * big AS p FROM ext ORDER BY id',
    // NULL on either side propagates.
    'SELECT id, u8_a * i32_b AS p FROM ext ORDER BY id',
  ])('%s', async (sql) => {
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
    expect(local.toRecords()).toEqual(remote.toRecords());
  });

  it('a literal multiplier uses the same widening path', async () => {
    // A common shape in the compilers: `value * 100`. Float × int literal
    // promotes to Float64.
    const sql = 'SELECT id, f * 100 AS p FROM ext ORDER BY id';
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
    expect(local.toRecords()).toEqual(remote.toRecords());
  });
});
