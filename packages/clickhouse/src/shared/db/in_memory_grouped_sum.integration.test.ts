import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bool, float32, int32, uint64, utf8 } from '@uwdata/flechette';
import { q } from '@noemata/sql/query_node.ts';
import { ClickHouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { CLICKHOUSE_PINNED_SETTINGS } from '@noemata/clickhouse-sql/pinned_settings.ts';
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
    service: ['a', 'a', 'b'],
    count: [(1n << 64n) - 1n, 1n, 4n],
    signed: [1, 2, -4],
    ratio: [1.25, 2.5, 4.5],
    flag: [true, false, true],
  },
  {
    types: {
      service: utf8(),
      count: uint64(),
      signed: int32(),
      ratio: float32(),
      flag: bool(),
    },
  },
);
const dialect = new ClickHouseDialect(CLICKHOUSE_PINNED_SETTINGS);

describe('grouped SUM matches ClickHouse', () => {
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
    'SELECT service, sum(count) AS total FROM ext GROUP BY service ORDER BY service',
    'SELECT service, sum(signed) AS total FROM ext GROUP BY service ORDER BY service',
    'SELECT service, sum(ratio) AS total FROM ext GROUP BY service ORDER BY service',
    'SELECT service, sum(flag) AS total FROM ext GROUP BY service ORDER BY service',
    "SELECT sum(coalesce(count, 0)) AS total FROM ext WHERE service = 'missing'",
    "SELECT sum(count) AS total FROM ext WHERE service = 'missing'",
  ])('%s', async (sql) => {
    const tables = new Map([['ext', data]]);
    const { plan, parameters } = planInMemoryQuery(
      dialect.parseOrThrow(q.uncached, sql),
      inMemorySchemas(tables),
      {},
      dialect,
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
