import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { int32 } from '@uwdata/flechette';
import { q } from '@noemata/sql/query_node.ts';
import { ClickHouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { CLICKHOUSE_PINNED_SETTINGS } from '@noemata/clickhouse-sql/pinned_settings.ts';
import { InMemoryNullConversionError } from '@noemata/frames/shared/db/in_memory_null_conversion_error.ts';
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
  { id: [1, 2, 3, 4], nullable: [0, 1, null, 3] },
  { types: { id: int32(), nullable: int32() } },
);

describe('CAST(x AS Float64) matches ClickHouse', () => {
  let client: ClickHouseClientLike;
  const controller = new AbortController();
  beforeAll(() => {
    client = createTestClient();
  });
  afterAll(async () => {
    controller.abort();
    await client.close();
  });

  const dialect = new ClickHouseDialect(CLICKHOUSE_PINNED_SETTINGS);

  it.each([
    'SELECT id, CAST(0 AS Float64) AS seed FROM ext ORDER BY id',
    'SELECT id, CAST(1 AS Float64) AS one, CAST(0 AS Float64) AS zero FROM ext ORDER BY id',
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

  it.each([0, 1] as const)(
    'matches nullable cast behavior with cast_keep_nullable=%s',
    async (setting) => {
      const sql = 'SELECT id, CAST(nullable AS Float64) AS f FROM ext ORDER BY id';
      const castDialect = new ClickHouseDialect({
        ...CLICKHOUSE_PINNED_SETTINGS,
        cast_keep_nullable: setting,
      });
      const tables = new Map([['ext', data]]);
      const { plan, parameters } = planInMemoryQuery(
        castDialect.parseOrThrow(q.uncached, sql),
        inMemorySchemas(tables),
        {},
        castDialect,
      );
      if (!isInMemoryPlan(plan)) {
        throw new Error(plan.remote.reason);
      }
      const remoteSql = `${sql} SETTINGS cast_keep_nullable = ${setting}`;
      const executeRemote = () =>
        executeWithExternalTables(
          { query: remoteSql, signal: controller.signal },
          [dataTableToClickHouseExternal('ext', data)],
          createTestConnection(),
          { text: sql, executed: remoteSql },
          { work: { kind: 'panel' } },
        );
      if (setting === 0) {
        expect(() =>
          executeInMemoryPlan(plan.in_memory, tables, { parameters, program: null }),
        ).toThrow(InMemoryNullConversionError);
        await expect(executeRemote()).rejects.toThrow(
          'Cannot convert NULL value to non-Nullable type',
        );
      } else {
        const local = executeInMemoryPlan(plan.in_memory, tables, { parameters, program: null });
        const remote = await executeRemote();
        expect(local.toRecords()).toEqual(remote.toRecords());
        expect(inMemorySchemas(new Map([['result', local]]))).toEqual(
          inMemorySchemas(new Map([['result', remote]])),
        );
      }
    },
  );
});
