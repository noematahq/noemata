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

const data = Table.fromArrays({ id: [1, 2, 3] }, { types: { id: int32() } });

const dialect = clickhouseDialect;

describe('NULL projection matches ClickHouse', () => {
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
    // A projection item whose value type is only `null` — CH emits
    // `Nullable(Nothing)`; the executor emits an Arrow Null column.
    'SELECT id, NULL AS empty FROM ext ORDER BY id',
    // Multiple null-only items alongside typed ones, matching the
    // identity-record emit shape (several attributes are always NULL).
    'SELECT id, NULL AS a, NULL AS b, NULL AS c FROM ext ORDER BY id',
    // A NULL branch in a CASE inside a projection stays planned.
    'SELECT id, CASE WHEN id > 1 THEN NULL ELSE id END AS opt FROM ext ORDER BY id',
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

  it('a NULL-typed GROUP BY key still refuses', () => {
    const tables = new Map([['ext', data]]);
    const { plan } = planInMemoryQuery(
      dialect.parseOrThrow(q.uncached, 'SELECT NULL AS k, count() AS n FROM ext GROUP BY k'),
      inMemorySchemas(tables),
      {},
      dialect,
    );
    expect(isInMemoryPlan(plan)).toBe(false);
  });
});
