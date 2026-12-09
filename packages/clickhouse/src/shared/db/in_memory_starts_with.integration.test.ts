import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { int32, utf8 } from '@uwdata/flechette';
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
    frame: ['services', 'services/checkout', 'servicesx', null, '', 'héllo/wörld'],
    prefix: ['services', 'services/', '', 'services', '', 'hé'],
  },
  { types: { id: int32(), frame: utf8(), prefix: utf8() } },
);

describe('startsWith and two-argument concat match ClickHouse', () => {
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
    'SELECT id, startsWith(frame, prefix) AS m FROM ext ORDER BY id',
    "SELECT id, startsWith(frame, concat(prefix, '/')) AS m FROM ext ORDER BY id",
    "SELECT id, concat(frame, '/') AS m FROM ext ORDER BY id",
    "SELECT id FROM ext WHERE startsWith(frame, 'services/') ORDER BY id",
    "SELECT id FROM ext WHERE {frame:String} = '' OR frame = {frame:String} OR startsWith(frame, concat({frame:String}, '/')) ORDER BY id",
    'SELECT id FROM ext WHERE NOT startsWith(frame, prefix) ORDER BY id',
  ])('%s', async (sql) => {
    const tables = new Map([['ext', data]]);
    const parameters = { frame: 'services' };
    const root = clickhouseDialect.parseOrThrow(q.uncached, sql);
    const planned = planInMemoryQuery(root, inMemorySchemas(tables), parameters, clickhouseDialect);
    const { plan } = planned;
    if (!isInMemoryPlan(plan)) {
      throw new Error(plan.remote.reason);
    }
    // The placeholders plan as execution parameters.
    const local = executeInMemoryPlan(plan.in_memory, tables, {
      parameters: planned.parameters,
      program: null,
    });
    const remote = await executeWithExternalTables(
      { query: sql, query_params: parameters, signal: controller.signal },
      [dataTableToClickHouseExternal('ext', data)],
      createTestConnection(),
      { text: sql, executed: sql },
      { work: { kind: 'panel' } },
    );
    expect(local.toRecords()).toEqual(remote.toRecords());
  });
});
