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
    service: ['a', 'a', 'a', 'b', 'b', 'c'],
    value: [30, 10, 20, 50, 40, 60],
  },
  { types: { id: int32(), service: utf8(), value: int32() } },
);

describe('row_number() OVER matches ClickHouse', () => {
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
    // The alert-order shape: global ranking by an ORDER BY expression.
    'SELECT id, row_number() OVER (ORDER BY value) AS rn FROM ext ORDER BY id',
    // `*` mixed with a row_number — the alert-order query's exact shape.
    'SELECT *, row_number() OVER (ORDER BY value DESC) AS rn FROM ext ORDER BY id',
    // A partitioned ranking: rank within each service by value.
    'SELECT id, row_number() OVER (PARTITION BY service ORDER BY value) AS rn FROM ext ORDER BY id',
    // Multi-key ORDER BY inside the window.
    'SELECT id, row_number() OVER (ORDER BY value DESC, service) AS rn FROM ext ORDER BY id',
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

  it('a window without ORDER BY still refuses for row_number', () => {
    const tables = new Map([['ext', data]]);
    const { plan } = planInMemoryQuery(
      clickhouseDialect.parseOrThrow(q.uncached, 'SELECT id, row_number() OVER () AS rn FROM ext'),
      inMemorySchemas(tables),
      {},
      clickhouseDialect,
    );
    expect(isInMemoryPlan(plan)).toBe(false);
  });

  it('an unsupported window function stays remote', () => {
    const tables = new Map([['ext', data]]);
    // `avg()` has no in-memory reducer; the planner refuses it.
    const { plan } = planInMemoryQuery(
      clickhouseDialect.parseOrThrow(q.uncached, 'SELECT id, avg(value) OVER () AS n FROM ext'),
      inMemorySchemas(tables),
      {},
      clickhouseDialect,
    );
    expect(isInMemoryPlan(plan)).toBe(false);
  });
});
