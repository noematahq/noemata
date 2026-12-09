import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { float64, int32, list, utf8, Table as ArrowTable } from '@uwdata/flechette';
import { q } from '@noemata/sql/query_node.ts';
import { ClickHouseDialect, clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { isInMemoryPlan } from '@noemata/sql/plan/query_plan.ts';
import { executeInMemoryPlan } from '@noemata/frames/shared/db/execute_in_memory_plan.ts';
import { inMemorySchemas } from '@noemata/frames/shared/db/in_memory_schema.ts';
import { Table } from '@noemata/table/table.ts';
import { createTestClient, createTestConnection } from '../testing/test_client.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';
import { dataTableToClickHouseExternal } from './clickhouse_external_table.ts';
import { executeWithExternalTables } from './execute_with_external_tables.ts';

/** A table whose scalar columns are non-nullable and whose list cells are never NULL. */
function input(values: Record<string, unknown[]>, nullable: readonly string[]) {
  const table = Table.fromArrays(values, {
    types: {
      id: int32(),
      value: int32(),
      flag: int32(),
      s: utf8(),
      h: list(float64()),
      hs: list(utf8()),
    },
  });
  const arrow = table.toArrow();
  return Table.fromArrow(
    new ArrowTable(
      {
        ...arrow.schema,
        fields: arrow.schema.fields.map((field) => ({
          ...field,
          nullable: nullable.includes(field.name),
        })),
      },
      arrow.children,
    ),
  );
}

const data = input(
  {
    id: [1, 2, 3, 4],
    value: [30, -10, 20, 50],
    flag: [1, 0, 1, 0],
    s: ['a', 'b', 'c', 'd'],
    h: [[1.5, null, 3], [], [7], [1, 2, 3, 4, 5]],
    hs: [['critical', null, ''], [], ['warning'], []],
  },
  [],
);

describe('array shapes match ClickHouse', () => {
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
    // A literal array of the elements' common type, and an empty one.
    'SELECT id, array(value, 1.5) AS a, array(s, s) AS b FROM ext ORDER BY id',
    // The ring buffer push: append this occurrence's reading, NULL when absent.
    'SELECT id, arrayConcat(h, array(CASE WHEN flag = 1 THEN value ELSE NULL END)) AS a FROM ext ORDER BY id',
    "SELECT id, arrayConcat(hs, array(CASE WHEN flag = 1 THEN s ELSE NULL END), array('')) AS a FROM ext ORDER BY id",
    // The ring buffer cap, and the other offsets.
    'SELECT id, arraySlice(arrayConcat(h, array(value)), -3) AS a, arraySlice(h, 2) AS b, arraySlice(h, -1) AS c, arraySlice(h, 0) AS d, arraySlice(h, 9) AS e FROM ext ORDER BY id',
    // Arrays through coalesce and CASE.
    'SELECT id, coalesce(h, array()) AS a, CASE WHEN flag = 1 THEN h ELSE array() END AS b, arrayConcat(array(), h) AS c FROM ext ORDER BY id',
    // An array projected as it is.
    'SELECT id, h, hs FROM ext ORDER BY id',
  ])('%s', async (sql) => {
    await expectParity(sql, new Map([['ext', data]]), clickhouseDialect, {});
  });

  it.each([2, 1, 0, -1, -3, 9, -9])('arraySlice with the parameter offset %s', async (offset) => {
    await expectParity(
      'SELECT id, arraySlice(h, {offset:Int64}) AS a, arraySlice(hs, {offset:Int64}) AS b FROM ext ORDER BY id',
      new Map([['ext', data]]),
      clickhouseDialect,
      {},
      { offset },
    );
  });

  it('an outer join fills an unmatched array cell with the empty array', async () => {
    const left = Table.fromArrays({ k: [1, 2, 3] }, { types: { k: int32() } });
    const right = input(
      {
        id: [1, 3],
        value: [1, 3],
        flag: [1, 1],
        s: ['x', 'z'],
        h: [[1.5, null], [2]],
        hs: [['a'], []],
      },
      [],
    );
    const settings = { join_use_nulls: 1, join_default_strictness: 'ALL' };
    const sql =
      'SELECT l.k AS k, r.h AS h, coalesce(r.h, array()) AS h0, arrayConcat(r.h, array(l.k)) AS pushed FROM l LEFT JOIN r ON l.k = r.id ORDER BY k';
    await expectParity(
      sql,
      new Map([
        ['l', left],
        ['r', right],
      ]),
      new ClickHouseDialect(settings),
      settings,
    );
  });

  it.each([
    [
      'SELECT id, h = h AS same FROM ext',
      'projection_item',
      'a binary projection item is not supported in memory',
    ],
    [
      'SELECT id, arraySlice(h, 1, 2) AS a FROM ext',
      'unsupported_function',
      'function "arraySlice" is not supported in memory',
    ],
    [
      'SELECT id, length(h) AS n FROM ext',
      'unsupported_function',
      'function "length" is not supported in memory',
    ],
    [
      'SELECT h, count() AS n FROM ext GROUP BY h',
      'group_by_expression',
      'GROUP BY contains an expression or type not supported in memory',
    ],
  ])('%s stays remote', (sql, keyword, reason) => {
    const { plan } = planInMemoryQuery(
      clickhouseDialect.parseOrThrow(q.uncached, sql),
      inMemorySchemas(new Map([['ext', data]])),
      {},
      clickhouseDialect,
    );
    expect(plan).toEqual({ remote: { keyword, reason, refusals: [] } });
  });

  it.each([
    // The executor compared the arrays by identity and returned 'miss' for every row.
    [
      "SELECT id, CASE array(s) WHEN array('a') THEN 'match' ELSE 'miss' END AS r FROM ext ORDER BY id LIMIT 2",
      'projection_item',
      [
        { id: 1, r: 'match' },
        { id: 2, r: 'miss' },
      ],
    ],
    // The executor sorted the arrays by their string forms, which are equal,
    // and returned the row for id = 1.
    [
      "SELECT id, if(id = 1, array('a,b'), array('a', 'b')) AS k FROM ext ORDER BY k LIMIT 1",
      'order_by_type',
      [{ id: 2, k: ['a', 'b'] }],
    ],
    [
      "SELECT id FROM ext GROUP BY id ORDER BY if(id = 1, array('a,b'), array('a', 'b')) LIMIT 1",
      'order_by_type',
      [{ id: 2 }],
    ],
  ])(
    '%s stays remote, as ClickHouse compares arrays by their elements',
    async (sql, keyword, rows) => {
      const tables = new Map([['ext', data]]);
      const { plan } = planInMemoryQuery(
        clickhouseDialect.parseOrThrow(q.uncached, sql),
        inMemorySchemas(tables),
        {},
        clickhouseDialect,
      );
      const remote = await executeWithExternalTables(
        { query: sql, signal: controller.signal, clickhouse_settings: {} },
        [...tables].map(([name, table]) => dataTableToClickHouseExternal(name, table)),
        createTestConnection(),
        { text: sql, executed: sql },
        { work: { kind: 'panel' } },
      );
      expect({
        keyword: 'remote' in plan ? plan.remote.keyword : null,
        remote: remote.toRecords(),
      }).toEqual({ keyword, remote: rows });
    },
  );

  async function expectParity(
    sql: string,
    tables: Map<string, Table>,
    dialect: ClickHouseDialect,
    settings: Record<string, string | number>,
    values: Record<string, unknown> = {},
  ): Promise<void> {
    const { plan, parameters } = planInMemoryQuery(
      dialect.parseOrThrow(q.uncached, sql),
      inMemorySchemas(tables),
      values,
      dialect,
    );
    if (!isInMemoryPlan(plan)) {
      throw new Error(plan.remote.reason);
    }
    const local = executeInMemoryPlan(plan.in_memory, tables, { parameters, program: null });
    const remote = await executeWithExternalTables(
      {
        query: sql,
        signal: controller.signal,
        clickhouse_settings: settings,
        query_params: values,
      },
      [...tables].map(([name, table]) => dataTableToClickHouseExternal(name, table)),
      createTestConnection(),
      { text: sql, executed: sql },
      { work: { kind: 'panel' } },
    );
    const records = (table: Table) =>
      table
        .toRecords()
        .map((row) =>
          JSON.stringify(row, (_key, value: unknown) =>
            ArrayBuffer.isView(value) ? Array.from(value as unknown as ArrayLike<unknown>) : value,
          ),
        );
    expect(records(local)).toEqual(records(remote));
    // ClickHouse names a list's child field `item`; a list column read from
    // an uploaded table keeps its own child name, so only the child's type
    // and nullability are compared.
    const fields = (table: Table) =>
      table.toArrow().schema.fields.map(({ name, type, nullable }) => ({
        name,
        type:
          'children' in type
            ? {
                ...type,
                children: type.children.map((child) => ({
                  type: child.type,
                  nullable: child.nullable,
                })),
              }
            : type,
        nullable,
      }));
    expect(fields(local)).toEqual(fields(remote));
  }
});
