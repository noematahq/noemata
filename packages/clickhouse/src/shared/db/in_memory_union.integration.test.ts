import { afterAll, describe, expect, it } from 'vitest';
import { float64, int32, utf8, Table as ArrowTable, type DataType } from '@uwdata/flechette';
import { q } from '@noemata/sql/query_node.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { isInMemoryPlan } from '@noemata/sql/plan/query_plan.ts';
import { executeInMemoryPlan } from '@noemata/frames/shared/db/execute_in_memory_plan.ts';
import { inMemorySchemas } from '@noemata/frames/shared/db/in_memory_schema.ts';
import { Table } from '@noemata/table/table.ts';
import { createTestConnection } from '../testing/test_client.ts';
import { dataTableToClickHouseExternal } from './clickhouse_external_table.ts';
import { executeWithExternalTables } from './execute_with_external_tables.ts';

/** A table whose columns are non-nullable except those in `nullable`. */
function input(
  values: Record<string, unknown[]>,
  types: Record<string, DataType>,
  nullable: readonly string[],
): Table {
  const arrow = Table.fromArrays(values, { types }).toArrow();
  return Table.fromArrow(
    new ArrowTable(
      {
        ...arrow.schema,
        fields: arrow.schema.fields.map((column) => ({
          ...column,
          nullable: nullable.includes(column.name),
        })),
      },
      arrow.children,
    ),
  );
}

const a = input(
  { i: [1, 2, 3], s: ['x', '', 'é'], ns: ['p', null, 'q'] },
  { i: int32(), s: utf8(), ns: utf8() },
  ['ns'],
);
const b = input(
  { j: [2, 5], t: ['y', 'z'], u: [0.5, -1] },
  { j: int32(), t: utf8(), u: float64() },
  [],
);
const empty = input({ j: [], t: [], u: [] }, { j: int32(), t: utf8(), u: float64() }, []);

describe('UNION ALL matches ClickHouse', () => {
  const controller = new AbortController();
  afterAll(() => {
    controller.abort();
  });

  it.each([
    // Names from the first arm, columns by position.
    'SELECT * FROM (SELECT i, s FROM a UNION ALL SELECT j AS other, t FROM b) ORDER BY i, s',
    // A nullable arm makes the column nullable.
    'SELECT * FROM (SELECT ns AS v FROM a UNION ALL SELECT t FROM b) ORDER BY v',
    'SELECT * FROM (SELECT t AS v FROM b UNION ALL SELECT ns FROM a) ORDER BY v',
    // An empty arm, and an arm whose filter keeps no row.
    'SELECT * FROM (SELECT j, t FROM e UNION ALL SELECT j, t FROM b WHERE j > 100 UNION ALL SELECT i, s FROM a) ORDER BY j',
    // A chain of arms, each with its own clauses.
    'SELECT * FROM (SELECT i AS k FROM a WHERE i > 1 UNION ALL SELECT j FROM b UNION ALL SELECT i FROM a ORDER BY i DESC LIMIT 1) ORDER BY k',
    // The union read by grouping, an aggregate and a filter above it.
    "SELECT k, count() AS n FROM (SELECT i AS k, s AS v FROM a UNION ALL SELECT j, t FROM b) WHERE v != 'z' GROUP BY k ORDER BY k",
  ])('%s', async (sql) => {
    await expectParity(sql);
  });

  it('a root UNION ALL returns every arm row', async () => {
    const sql = 'SELECT i, s FROM a UNION ALL SELECT j, t FROM b';
    const { local, remote } = await results(sql);
    const sorted = (table: Table) =>
      table
        .toRecords()
        .map((row) => JSON.stringify(row))
        .sort();
    expect(sorted(local)).toEqual(sorted(remote));
    expect(fields(local)).toEqual(fields(remote));
  });

  it.each([
    ['SELECT i FROM a UNION ALL SELECT u FROM b', 'union_column_types'],
    ['SELECT i FROM a UNION DISTINCT SELECT j FROM b', 'set_operation'],
  ])('%s stays remote', (sql, keyword) => {
    const { plan } = planInMemoryQuery(
      clickhouseDialect.parseOrThrow(q.uncached, sql),
      schemas(),
      {},
      clickhouseDialect,
    );
    expect('remote' in plan && plan.remote.keyword).toBe(keyword);
  });

  function schemas() {
    return inMemorySchemas(tables);
  }

  async function results(sql: string): Promise<{ local: Table; remote: Table }> {
    const { plan, parameters } = planInMemoryQuery(
      clickhouseDialect.parseOrThrow(q.uncached, sql),
      schemas(),
      {},
      clickhouseDialect,
    );
    if (!isInMemoryPlan(plan)) {
      throw new Error(plan.remote.reason);
    }
    const local = executeInMemoryPlan(plan.in_memory, tables, { parameters, program: null });
    const remote = await executeWithExternalTables(
      { query: sql, signal: controller.signal, clickhouse_settings: {} },
      [...tables].map(([name, table]) => dataTableToClickHouseExternal(name, table)),
      createTestConnection(),
      { text: sql, executed: sql },
      { work: { kind: 'panel' } },
    );
    return { local, remote };
  }

  async function expectParity(sql: string): Promise<void> {
    const { local, remote } = await results(sql);
    expect(local.toRecords()).toEqual(remote.toRecords());
    expect(fields(local)).toEqual(fields(remote));
  }
});

const tables = new Map([
  ['a', a],
  ['b', b],
  ['e', empty],
]);

function fields(table: Table) {
  return table
    .toArrow()
    .schema.fields.map(({ name, type, nullable }) => ({ name, type, nullable }));
}
