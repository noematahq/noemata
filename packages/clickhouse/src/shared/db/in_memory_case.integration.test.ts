import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { float32, int32, int64 } from '@uwdata/flechette';
import { q } from '@noemata/sql/query_node.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { isInMemoryPlan } from '@noemata/sql/plan/query_plan.ts';
import { executeInMemoryPlan } from '@noemata/frames/shared/db/execute_in_memory_plan.ts';
import { inMemorySchemas } from '@noemata/frames/shared/db/in_memory_schema.ts';
import { Table } from '@noemata/table/table.ts';
import { isChDBEngine } from '../testing/test_engine.ts';
import { createTestClient, createTestConnection } from '../testing/test_client.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';
import { dataTableToClickHouseExternal } from './clickhouse_external_table.ts';
import { executeWithExternalTables } from './execute_with_external_tables.ts';

const data = Table.fromArrays(
  {
    id: [1, 2, 3],
    f: [1.5, null, 3.5],
    n: [1, null, 3],
    wide: [9007199254740993n, null, 0n],
    text: ['a', null, 'b'],
  },
  { types: { f: float32(), id: int32(), n: int32(), wide: int64() } },
);

describe('CASE values and types match ClickHouse', () => {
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
    "CASE WHEN n > 1 THEN 'large' ELSE 'small' END",
    "CASE text WHEN 'a' THEN 1 WHEN 'b' THEN 2 END",
    'CASE text WHEN NULL THEN 1 ELSE 0 END',
    'CASE WHEN n IS NULL THEN 0 ELSE n END',
    'CASE WHEN n IS NULL THEN 0 ELSE wide END',
    'CASE WHEN n > 1 THEN 1.5 ELSE n END',
    'CASE WHEN n > 1 THEN true ELSE false END',
    'CASE WHEN n > 1 THEN n = 3 ELSE n = 1 END',
    "if(n > 1, 'large', 'small')",
    "multiIf(n > 1, 'large', n IS NULL, 'missing', 'small')",
    'CASE WHEN n > 1 THEN f ELSE 1 END',
    'CASE WHEN n > 1 THEN f ELSE n END',
    // Requires the ClickHouse ≥ 26.6 CASE fix (PR #105556). Skipped for the
    // chDB engine, whose embedded server is 26.5.1 and still returns the
    // ELSE branch. Re-enable this case once chDB advances past 26.5.
    ...(isChDBEngine() ? [] : ['CASE NULL WHEN NULL THEN 1 ELSE 0 END']),
    "caseWithExpression(text, 'a', 1, 0)",
    'isNull(n)',
    'n = 1',
  ])('%s', async (expression) => {
    const sql = `SELECT ${expression} AS result FROM ext ORDER BY id`;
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
    expect(
      local.toArrow().schema.fields.map(({ name, type, nullable }) => ({ name, type, nullable })),
    ).toEqual(
      remote.toArrow().schema.fields.map(({ name, type, nullable }) => ({ name, type, nullable })),
    );
  });
});
