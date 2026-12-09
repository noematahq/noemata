import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { float64, int32, Table as ArrowTable } from '@uwdata/flechette';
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

const input = Table.fromArrays(
  {
    id: [1, 2, 3, 4, 5],
    a: [3, -1, 0, 7, 2],
    b: [5, 5, 0, -2, 2],
    c: [null, 4, null, 1, null],
    s: ['x', null, 'z', null, 'a'],
    x: [3, Number.NaN, 1, Number.NaN, 5],
    y: [Number.NaN, 2, Number.NaN, Number.NaN, Number.NaN],
    z: [2, 4, Number.NaN, 1, null],
    // Non-nullable float columns.
    p: [3, Number.NaN, Number.NaN, 1, 3],
    q: [Number.NaN, 3, Number.NaN, 2, 2],
    r: [2, 2, 2, Number.NaN, Number.NaN],
  },
  {
    types: {
      id: int32(),
      a: int32(),
      b: int32(),
      c: int32(),
      x: float64(),
      y: float64(),
      z: float64(),
      p: float64(),
      q: float64(),
      r: float64(),
    },
  },
);
const arrow = input.toArrow();
const data = Table.fromArrow(
  new ArrowTable(
    {
      ...arrow.schema,
      fields: arrow.schema.fields.map((field) =>
        ['id', 'a', 'b', 'p', 'q', 'r'].includes(field.name)
          ? { ...field, nullable: false }
          : field,
      ),
    },
    arrow.children,
  ),
);

describe('greatest and least values match ClickHouse', () => {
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
    'SELECT id, greatest(a, b) AS m FROM ext ORDER BY id',
    'SELECT id, least(a, b) AS m FROM ext ORDER BY id',
    'SELECT id, greatest(a, b, 0) AS m FROM ext ORDER BY id',
    'SELECT id, greatest(a, 0) AS clamped FROM ext ORDER BY id',
    // ClickHouse skips NULL arguments and returns NULL only when every argument is NULL.
    'SELECT id, greatest(a, c) AS m FROM ext ORDER BY id',
    'SELECT id, least(c, a, b) AS m FROM ext ORDER BY id',
    'SELECT id, greatest(c, c) AS m FROM ext ORDER BY id',
    "SELECT id, greatest('m', s) AS m FROM ext ORDER BY id",
    "SELECT id, least(s, 'm') AS m FROM ext ORDER BY id",
    'SELECT id, greatest(c, a, c, b) AS m FROM ext ORDER BY id',
    'SELECT id, least(a, c, b, 0) AS m FROM ext ORDER BY id',
    // ClickHouse skips NaN arguments of a call over columns.
    'SELECT id, greatest(x, y) AS m FROM ext ORDER BY id',
    'SELECT id, least(y, x) AS m FROM ext ORDER BY id',
    'SELECT id, greatest(x, y, z) AS m FROM ext ORDER BY id',
    'SELECT id, least(x, y, z) AS m FROM ext ORDER BY id',
    'SELECT id, greatest(y, z, a) AS m FROM ext ORDER BY id',
    'SELECT id, least(z, c, x) AS m FROM ext ORDER BY id',
    // A NaN argument is the result when every other argument is NULL.
    'SELECT id, greatest(z, y) AS m FROM ext ORDER BY id',
    'SELECT id, least(y, z) AS m FROM ext ORDER BY id',
    // Without a nullable argument, two arguments read `a > b ? a : b`; more skip NaN.
    'SELECT id, greatest(p, q) AS m FROM ext ORDER BY id',
    'SELECT id, least(p, q) AS m FROM ext ORDER BY id',
    'SELECT id, greatest(q, p) AS m FROM ext ORDER BY id',
    'SELECT id, greatest(p, q, r) AS m FROM ext ORDER BY id',
    'SELECT id, least(p, q, r) AS m FROM ext ORDER BY id',
    'SELECT id, greatest(p, z) AS m FROM ext ORDER BY id',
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
});
