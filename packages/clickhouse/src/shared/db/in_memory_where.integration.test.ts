import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { float64, int64, utf8 } from '@uwdata/flechette';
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
    id: [1, 2, 3, 4, 5],
    n: [1, Number.NaN, null, -1, 0],
    wide: [9007199254740993n, 9007199254740992n, null, -1n, 0n],
    text: ['\uE000', '\u{10000}', null, 'a', ''],
  },
  { types: { n: float64(), wide: int64(), text: utf8() } },
);

describe('in-memory WHERE matches ClickHouse', () => {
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
    'n > 0',
    'n >= 0',
    'n < 0',
    'n <= 0',
    'n = n',
    'n != n',
    'n IS NULL',
    'isNull(n)',
    'isNotNull(n)',
    'NOT (n > 0)',
    'n > 0 OR n IS NULL',
    'n > 0 AND n IS NULL',
    'true OR n = NULL',
    'false AND n = NULL',
    'NOT (false OR n = NULL)',
    'wide = 9007199254740993',
    'wide > 9007199254740992',
    'wide = n',
    'wide > n',
    "text > '\uE000'",
    "text != 'a'",
  ])('%s', async (predicate) => {
    const sql = `SELECT id FROM ext WHERE ${predicate} ORDER BY id`;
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
