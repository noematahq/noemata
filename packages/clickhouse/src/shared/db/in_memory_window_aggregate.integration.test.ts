import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bool, int32, utf8 } from '@uwdata/flechette';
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
    service: ['a', 'a', 'b', 'b', 'b', 'c'],
    value: [10, 20, 30, 40, 50, 60],
    flag: [true, false, true, false, true, false],
  },
  {
    types: {
      id: int32(),
      service: utf8(),
      value: int32(),
      flag: bool(),
    },
  },
);

describe('count/sum OVER match ClickHouse', () => {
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
    // count(*) over the whole table — every row sees the total count.
    'SELECT id, count(*) OVER () AS n FROM ext ORDER BY id',
    // count(*) partitioned — the alert-join `duplicates` shape.
    'SELECT id, count(*) OVER (PARTITION BY service) AS n FROM ext ORDER BY id',
    // sum(value) OVER () — the alert-join `sumOver(occupied)` shape.
    'SELECT id, sum(value) OVER () AS s FROM ext ORDER BY id',
    // sum with a partition — running totals per group (whole-partition frame).
    'SELECT id, sum(value) OVER (PARTITION BY service) AS s FROM ext ORDER BY id',
    // sum(<bool>) — ClickHouse types the operand as `UInt8` and returns
    // `UInt64`, matching a truthy count.
    'SELECT id, sum(flag) OVER (PARTITION BY service) AS s FROM ext ORDER BY id',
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
