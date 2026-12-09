import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { int32 } from '@uwdata/flechette';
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
  { id: [1, 2, 3], value: [10, 20, 30] },
  { types: { id: int32(), value: int32() } },
);

describe('* mixed with projection items matches ClickHouse', () => {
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
    // The alert-order shape: `SELECT *, <computed> AS n` — every source
    // column rides through, plus one computed column.
    'SELECT *, value + 1 AS next FROM ext ORDER BY id',
    // Aliased computed column between two stars, one of each side.
    'SELECT id AS pre, value + 1 AS next, id, value FROM ext ORDER BY id',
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

  it('a JOIN source with `*` mixed still refuses (the join binds columns by ref, not name)', () => {
    const tables = new Map([
      ['a', Table.fromArrays({ k: [1, 2] }, { types: { k: int32() } })],
      ['b', Table.fromArrays({ k: [1, 2] }, { types: { k: int32() } })],
    ]);
    const dialect = clickhouseDialect.withQuerySettings({ join_default_strictness: 'ALL' })!;
    const { plan } = planInMemoryQuery(
      dialect.parseOrThrow(q.uncached, 'SELECT *, 1 AS one FROM a INNER JOIN b ON a.k = b.k'),
      inMemorySchemas(tables),
      {},
      dialect,
    );
    expect(isInMemoryPlan(plan)).toBe(false);
  });

  it('a qualified `<table>.*` mixed still refuses', () => {
    const tables = new Map([['ext', data]]);
    const { plan } = planInMemoryQuery(
      clickhouseDialect.parseOrThrow(q.uncached, 'SELECT ext.*, 1 AS one FROM ext'),
      inMemorySchemas(tables),
      {},
      clickhouseDialect,
    );
    expect(isInMemoryPlan(plan)).toBe(false);
  });
});
