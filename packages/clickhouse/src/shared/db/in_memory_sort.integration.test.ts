import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { utf8 } from '@uwdata/flechette';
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
  { text: ['𐀀', '\uE000', 'A', null, '😀', 'a'] },
  { types: { text: utf8() } },
);

describe('string ordering matches ClickHouse', () => {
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
    'SELECT text FROM ext ORDER BY text',
    'SELECT text FROM ext ORDER BY text DESC LIMIT 3',
    'SELECT text, count(*) AS n FROM ext GROUP BY text ORDER BY text',
    "SELECT CASE WHEN text IS NULL THEN 'missing' ELSE text END AS label FROM ext ORDER BY label DESC",
    'SELECT a.text AS label FROM ext AS a CROSS JOIN (SELECT text FROM ext LIMIT 1) AS b ORDER BY label DESC LIMIT 3',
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
    expect(
      local.toArrow().schema.fields.map(({ name, type, nullable }) => ({ name, type, nullable })),
    ).toEqual(
      remote.toArrow().schema.fields.map(({ name, type, nullable }) => ({ name, type, nullable })),
    );
  });
});
