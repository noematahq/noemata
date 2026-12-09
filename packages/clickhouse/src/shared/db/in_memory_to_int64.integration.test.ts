import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { float64, int32, uint64, Table as ArrowTable } from '@uwdata/flechette';
import { q } from '@noemata/sql/query_node.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { isInMemoryPlan } from '@noemata/sql/plan/query_plan.ts';
import { executeInMemoryPlan } from '@noemata/frames/shared/db/execute_in_memory_plan.ts';
import { inMemorySchemas } from '@noemata/frames/shared/db/in_memory_schema.ts';
import { InMemoryConversionError } from '@noemata/frames/shared/db/in_memory_conversion_error.ts';
import { Table } from '@noemata/table/table.ts';
import { createTestClient, createTestConnection } from '../testing/test_client.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';
import { dataTableToClickHouseExternal } from './clickhouse_external_table.ts';
import { executeWithExternalTables } from './execute_with_external_tables.ts';

// ClickHouse converts a float at or above 2^63 by the server's CPU, so none is here;
// -9.3e18 becomes INT64_MIN on x86-64 and arm64.
const floats = [2.9, -2.9, 0, -0, 1e18, -1e18, -9.3e18, null];

/** `f` and `n` carry a NULL reading; `big` holds values above 2^63. */
function input(): Table {
  const table = Table.fromArrays(
    {
      id: floats.map((_, index) => index + 1),
      f: floats,
      n: floats.map((value, index) => (value === null ? null : index - 3)),
      big: floats.map((_, index) => (index === 0 ? 18446744073709551615n : BigInt(index) << 62n)),
    },
    { types: { id: int32(), f: float64(), n: int32(), big: uint64() } },
  );
  const arrow = table.toArrow();
  return Table.fromArrow(
    new ArrowTable(
      {
        ...arrow.schema,
        fields: arrow.schema.fields.map((field) => ({
          ...field,
          nullable: field.name === 'f' || field.name === 'n',
        })),
      },
      arrow.children,
    ),
  );
}
const data = input();

describe('toInt64 matches ClickHouse', () => {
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
    'SELECT id, toInt64(n) AS v FROM ext ORDER BY id',
    'SELECT id, toInt64(f) AS v FROM ext ORDER BY id',
    'SELECT id, toInt64(big) AS v FROM ext ORDER BY id',
    'SELECT id, toInt64(n * 2) AS v FROM ext ORDER BY id',
    'SELECT id, CAST(big AS Int64) AS v FROM ext ORDER BY id',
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
    expect(local.toArrow().schema.fields.map(({ type, nullable }) => ({ type, nullable }))).toEqual(
      remote.toArrow().schema.fields.map(({ type, nullable }) => ({ type, nullable })),
    );
  });

  it('raises in memory for a float at or above 2^63', () => {
    const tables = new Map([
      ['ext', Table.fromArrays({ f: [9.3e18] }, { types: { f: float64() } })],
    ]);
    const { plan, parameters } = planInMemoryQuery(
      clickhouseDialect.parseOrThrow(q.uncached, 'SELECT toInt64(f) AS v FROM ext'),
      inMemorySchemas(tables),
      {},
      clickhouseDialect,
    );
    if (!isInMemoryPlan(plan)) {
      throw new Error(plan.remote.reason);
    }
    expect(() =>
      executeInMemoryPlan(plan.in_memory, tables, { parameters, program: null }),
    ).toThrow(InMemoryConversionError);
  });
});
