import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { float64, int32, int8, utf8 } from '@uwdata/flechette';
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
    id: [1, 2, 3, 4, 5, 6],
    service: ['a', 'a', 'a', 'b', 'b', 'c'],
    value: [30, -10, 20, 50, -40, 60],
    flag: [0, 1, 0, 1, 0, 1],
    small: [-128, 127, -1, 0, 5, -5],
    ratio: [-1.5, 2.25, -0, 0, 1e21, -3],
    hole: [1, null, -3, null, 5, -6],
  },
  {
    types: {
      id: int32(),
      service: utf8(),
      value: int32(),
      flag: int32(),
      small: int8(),
      ratio: float64(),
      hole: int32(),
    },
  },
);

describe('a window function inside an expression matches ClickHouse', () => {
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
    // The alert join's `admitted` under `limit`: a candidate flag AND a rank
    // against the free slots, `limit - sum(occupied) OVER ()`.
    'SELECT id, flag = 0 AND row_number() OVER (ORDER BY flag = 0 DESC, abs(value) DESC, id) <= 4 - sum(flag) OVER () AS admitted FROM ext ORDER BY id',
    // The alert join's `rejected`: the candidates beyond the clamped capacity.
    'SELECT id, greatest(sum(flag) OVER () - greatest(2 - sum(flag = 0) OVER (), 0), 0) AS rejected FROM ext ORDER BY id',
    // A window inside a CASE and one inside an arithmetic expression.
    "SELECT id, CASE WHEN count() OVER (PARTITION BY service) > 1 THEN 'shared' ELSE 'alone' END AS kind, value - sum(value) OVER (PARTITION BY service) AS rest FROM ext ORDER BY id",
    // The same window twice in one item, beside a projected window item and a plain column.
    'SELECT id, service, row_number() OVER (ORDER BY value) AS rn, row_number() OVER (ORDER BY value) * 2 + row_number() OVER (ORDER BY value) AS thrice FROM ext ORDER BY id',
    // `*` with a lifted window.
    'SELECT *, sum(value) OVER () > 100 AS heavy FROM ext ORDER BY id',
    // `sum` over a nullable operand is nullable; over a non-nullable one it is not.
    'SELECT id, sum(hole) OVER (PARTITION BY service) IS NULL AS empty, sum(value) OVER (PARTITION BY service) + 1 AS total FROM ext ORDER BY id',
  ])('%s', async (sql) => {
    await expectParity(sql);
  });

  it.each([
    // Signed integers turn unsigned, so the minimum has room; floats keep their width.
    'SELECT id, abs(value) AS v, abs(small) AS s, abs(ratio) AS r, abs(hole) AS h FROM ext ORDER BY id',
    'SELECT id, abs(value) - 50 AS below, abs(small) + 200 AS above FROM ext ORDER BY id',
  ])('%s', async (sql) => {
    await expectParity(sql);
  });

  it.each([
    [
      'SELECT id, avg(value) OVER () > 1 AS above FROM ext',
      'window_function',
      'the window function is not supported in memory',
    ],
    [
      'SELECT id, row_number() OVER () <= 2 AS head FROM ext',
      'row_number_order',
      'row_number() requires an ORDER BY in the window',
    ],
    [
      'SELECT id, row_number() OVER (ORDER BY value ROWS BETWEEN 1 PRECEDING AND CURRENT ROW) <= 2 AS head FROM ext',
      'window_frame',
      'a custom window frame is not supported in memory',
    ],
    [
      'SELECT id, abs(service) AS s FROM ext',
      'unsupported_function',
      'function "abs" is not supported in memory',
    ],
  ])('%s stays remote', (sql, keyword, reason) => {
    const tables = new Map([['ext', data]]);
    const { plan } = planInMemoryQuery(
      clickhouseDialect.parseOrThrow(q.uncached, sql),
      inMemorySchemas(tables),
      {},
      clickhouseDialect,
    );
    expect(plan).toEqual({ remote: { keyword, reason, refusals: [] } });
  });

  async function expectParity(sql: string): Promise<void> {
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
    const fields = (table: Table) =>
      table.toArrow().schema.fields.map(({ name, type, nullable }) => ({ name, type, nullable }));
    expect(fields(local)).toEqual(fields(remote));
  }
});
