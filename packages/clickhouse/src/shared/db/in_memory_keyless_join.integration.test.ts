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

const single = (name: string, value: number) =>
  Table.fromArrays({ [name]: [value] }, { types: { [name]: int32() } });

const empty = (name: string) => Table.fromArrays({ [name]: [] }, { types: { [name]: int32() } });

describe('FULL/LEFT JOIN ... ON true matches ClickHouse', () => {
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
    // The ungrouped-detection shape: prior × current, single rows on each
    // side. FULL JOIN ON true pairs the two — no null extension because
    // both sides have a row.
    ['FULL JOIN, both sides one row', 'FULL JOIN', single('p', 1), single('c', 2)],
    // Only the prior side is present — the current row null-extends.
    ['FULL JOIN, prior only', 'FULL JOIN', single('p', 1), empty('c')],
    // Only the current side is present — the prior row null-extends.
    ['FULL JOIN, current only', 'FULL JOIN', empty('p'), single('c', 2)],
    // LEFT JOIN: prior side always keeps its rows; current null-extends
    // when absent.
    ['LEFT JOIN, current absent', 'LEFT JOIN', single('p', 1), empty('c')],
  ])('%s', async (_label, join, prior, current) => {
    const sql = `SELECT p, c FROM prior ${join} current ON true ORDER BY p, c`;
    const tables = new Map([
      ['prior', prior],
      ['current', current],
    ]);
    // Detections send `join_default_strictness: 'ALL'` on every driver
    // query, so the planner also plans joins under that setting.
    const dialect = clickhouseDialect.withQuerySettings({ join_default_strictness: 'ALL' })!;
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
      [
        dataTableToClickHouseExternal('prior', prior),
        dataTableToClickHouseExternal('current', current),
      ],
      createTestConnection(),
      { text: sql, executed: sql },
      { work: { kind: 'panel' } },
    );
    expect(local.toRecords()).toEqual(remote.toRecords());
  });

  it('a JOIN ON with real conditions but no equality keys still stays remote', () => {
    const tables = new Map([
      ['a', single('x', 1)],
      ['b', single('y', 2)],
    ]);
    // A non-equality predicate doesn't produce equality keys — refuse
    // rather than degenerate to a Cartesian scan.
    const dialect = clickhouseDialect.withQuerySettings({ join_default_strictness: 'ALL' })!;
    const { plan } = planInMemoryQuery(
      dialect.parseOrThrow(q.uncached, 'SELECT x, y FROM a INNER JOIN b ON x < y'),
      inMemorySchemas(tables),
      {},
      dialect,
    );
    expect(isInMemoryPlan(plan)).toBe(false);
  });
});
