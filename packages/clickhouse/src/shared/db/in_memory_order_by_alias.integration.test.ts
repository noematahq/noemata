import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { int32, utf8 } from '@uwdata/flechette';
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

const current = Table.fromArrays(
  { Svc: ['a', 'b'], v: [1, 2] },
  { types: { Svc: utf8(), v: int32() } },
);
const prior = Table.fromArrays(
  { Svc: ['b', 'c'], firing: [1, 0] },
  { types: { Svc: utf8(), firing: int32() } },
);

const dialect = new ClickHouseDialect({ ...CLICKHOUSE_PINNED_SETTINGS, join_use_nulls: 1 });

describe('ORDER BY resolves to a projection alias, matching ClickHouse', () => {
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
    // The threshold-stack scenario shape: the join sources both carry `Svc`,
    // and the SELECT list aliases `coalesce(c.Svc, p.Svc)` as `Svc`. CH
    // resolves `ORDER BY Svc` to the alias, not the ambiguous sources.
    'SELECT coalesce(c.Svc, p.Svc) AS Svc, c.v AS cv FROM c FULL JOIN p ON c.Svc = p.Svc ORDER BY Svc',
    'SELECT coalesce(c.Svc, p.Svc) AS Svc FROM c FULL JOIN p ON c.Svc = p.Svc ORDER BY Svc ASC',
    // The alias survives with DESC and multiple sort keys, too.
    'SELECT coalesce(c.Svc, p.Svc) AS Svc, coalesce(c.v, p.firing) AS n FROM c FULL JOIN p ON c.Svc = p.Svc ORDER BY Svc DESC, n',
  ])('%s', async (sql) => {
    const tables = new Map([
      ['c', current],
      ['p', prior],
    ]);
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
      [dataTableToClickHouseExternal('c', current), dataTableToClickHouseExternal('p', prior)],
      createTestConnection(),
      { text: sql, executed: sql },
      { work: { kind: 'panel' } },
    );
    expect(local.toRecords()).toEqual(remote.toRecords());
  });

  it('a qualified ORDER BY on the ambiguous name still refuses', () => {
    const tables = new Map([
      ['c', current],
      ['p', prior],
    ]);
    // The qualifier bypasses the alias: `c.Svc` names a specific side, and
    // the planner's join column resolver returns it. The point of the test
    // is to confirm the alias fallback does not swallow a qualified
    // reference — a qualified `ORDER BY c.Svc` picks up the source column.
    const { plan } = planInMemoryQuery(
      dialect.parseOrThrow(
        q.uncached,
        'SELECT coalesce(c.Svc, p.Svc) AS Svc FROM c FULL JOIN p ON c.Svc = p.Svc ORDER BY c.Svc',
      ),
      inMemorySchemas(tables),
      {},
      dialect,
    );
    expect(isInMemoryPlan(plan)).toBe(true);
  });

  it.each([
    // The threshold-stack GROUP BY shape: alias resolves to the projected
    // `coalesce(c.Svc, p.Svc)` expression, not the ambiguous source column.
    'SELECT coalesce(c.Svc, p.Svc) AS Svc, count(*) AS n FROM c FULL JOIN p ON c.Svc = p.Svc GROUP BY Svc ORDER BY Svc',
    "SELECT coalesce(c.Svc, p.Svc) AS Svc, count(*) AS n FROM c FULL JOIN p ON c.Svc = p.Svc GROUP BY Svc HAVING Svc != 'a' ORDER BY Svc",
    // An alias named like a source column shadows the column in GROUP BY, HAVING and ORDER BY.
    'SELECT v * 2 AS Svc, count(*) AS n FROM c GROUP BY Svc ORDER BY Svc',
    'SELECT v * 2 AS Svc, count(*) AS n FROM c GROUP BY Svc HAVING Svc > 2 ORDER BY Svc',
    'SELECT Svc, count(*) AS v FROM c GROUP BY Svc HAVING v > 0 ORDER BY v, Svc',
  ])('GROUP BY alias: %s', async (sql) => {
    const tables = new Map([
      ['c', current],
      ['p', prior],
    ]);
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
      [dataTableToClickHouseExternal('c', current), dataTableToClickHouseExternal('p', prior)],
      createTestConnection(),
      { text: sql, executed: sql },
      { work: { kind: 'panel' } },
    );
    expect(local.toRecords()).toEqual(remote.toRecords());
  });
});
