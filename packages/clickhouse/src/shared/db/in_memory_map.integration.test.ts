import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { field, int32, list, map, utf8, Table as ArrowTable } from '@uwdata/flechette';
import { q } from '@noemata/sql/query_node.ts';
import { ClickHouseDialect, clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { isInMemoryPlan } from '@noemata/sql/plan/query_plan.ts';
import { executeInMemoryPlan } from '@noemata/frames/shared/db/execute_in_memory_plan.ts';
import { InMemoryMapSizeError } from '@noemata/frames/shared/db/in_memory_map_size_error.ts';
import { inMemorySchemas } from '@noemata/frames/shared/db/in_memory_schema.ts';
import { Table } from '@noemata/table/table.ts';
import { createTestClient, createTestConnection } from '../testing/test_client.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';
import { dataTableToClickHouseExternal } from './clickhouse_external_table.ts';
import { executeWithExternalTables } from './execute_with_external_tables.ts';

const TYPES = {
  id: int32(),
  s: utf8(),
  ns: utf8(),
  ks: list(field('item', utf8(), false)),
  vs: list(utf8()),
  // `Map(String, Nullable(String))`, and `Map(String, String)`.
  attributes: map(utf8(), utf8()),
  labels: map(utf8(), field('value', utf8(), false)),
};

/** A table whose columns are non-null except `ns`, and whose list elements are non-null except in `vs`. */
function input(values: Record<string, unknown[]>): Table {
  const arrow = Table.fromArrays(values, { types: TYPES }).toArrow();
  return Table.fromArrow(
    new ArrowTable(
      {
        ...arrow.schema,
        fields: arrow.schema.fields.map((column) => ({
          ...column,
          nullable: column.name === 'ns',
        })),
      },
      arrow.children,
    ),
  );
}

const data = input({
  id: [1, 2, 3, 4],
  s: ['cart', '', 'é', 'x'],
  ns: ['v', null, '', null],
  ks: [['a', 'b'], [], ['a', 'a'], ['k']],
  vs: [['x', null], [], ['first', 'second'], ['']],
  // Uploaded maps hold each key once: chDB 26.7 does not read a repeated key
  // of an uploaded map column as its first entry, as it does for a built map.
  attributes: [
    [
      ['service.name', 'cart'],
      ['k', '1'],
    ],
    [],
    [
      ['j', 'first'],
      ['k', null],
    ],
    [['', 'empty key']],
  ],
  labels: [[['k', 'v']], [], [['a', '']], [['k', 'w']]],
});

/**
 * Settings under which joins and aggregates over non-null values plan, so a
 * refusal names the map operand.
 */
const SETTINGS = {
  join_use_nulls: 0,
  join_default_strictness: 'ALL',
  aggregate_functions_null_for_empty: 0,
};
const settingsDialect = new ClickHouseDialect(SETTINGS);

describe('map shapes match ClickHouse', () => {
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
    // Map columns as they are, and their entries by key.
    "SELECT id, attributes, labels, attributes['service.name'] AS a, attributes['k'] AS b, attributes[''] AS c, attributes['absent'] AS d, labels['k'] AS e, labels['absent'] AS f FROM ext ORDER BY id",
    'SELECT id, attributes[s] AS a, labels[s] AS b FROM ext ORDER BY id',
    "SELECT id, arrayElement(labels, 'k') AS a FROM ext ORDER BY id",
    // Built maps: repeated keys, nullable values, a missing key of each value type.
    "SELECT id, map('service.name', s, 'k', 'v', 'k', s) AS m, map('a', s)['a'] AS a, map('a', s)['b'] AS b FROM ext ORDER BY id",
    "SELECT id, map('a', ns, 'b', s) AS m, map('a', ns)['a'] AS a, map('a', ns)['b'] AS b FROM ext ORDER BY id",
    "SELECT id, map('a', s, 'b', NULL) AS m FROM ext ORDER BY id",
    // Key and value arrays, empty arrays among them.
    "SELECT id, mapFromArrays(ks, vs) AS m, mapFromArrays(ks, ks)['a'] AS a, mapFromArrays(array('x', 'y'), array(s, ns)) AS b FROM ext ORDER BY id",
    // Maps through CASE and coalesce, and filtered by an entry.
    "SELECT id, if(id > 2, attributes, map('k', ns)) AS m, coalesce(labels, map('a', s)) AS c FROM ext WHERE labels['k'] != '' ORDER BY id",
  ])('%s', async (sql) => {
    await expectParity(sql, new Map([['ext', data]]), clickhouseDialect, {});
  });

  it('keeps an empty input typed', async () => {
    const empty = input({ id: [], s: [], ns: [], ks: [], vs: [], attributes: [], labels: [] });
    await expectParity(
      "SELECT id, attributes, labels['k'] AS a, map('a', ns) AS m, mapFromArrays(ks, vs) AS f FROM ext",
      new Map([['ext', empty]]),
      clickhouseDialect,
      {},
    );
  });

  it('an outer join fills an unmatched map cell with the empty map', async () => {
    const left = Table.fromArrays({ k: [1, 2, 4] }, { types: { k: int32() } });
    const settings = { join_use_nulls: 1, join_default_strictness: 'ALL' };
    await expectParity(
      "SELECT l.k AS k, r.attributes AS a, r.labels AS b, r.labels['k'] AS v FROM l LEFT JOIN r ON l.k = r.id ORDER BY k",
      new Map([
        ['l', left],
        ['r', data],
      ]),
      new ClickHouseDialect(settings),
      settings,
    );
  });

  it('fails on arrays of different lengths, as ClickHouse does', async () => {
    const sql = "SELECT id, mapFromArrays(ks, array('x')) AS m FROM ext";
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
    expect(() =>
      executeInMemoryPlan(plan.in_memory, tables, { parameters, program: null }),
    ).toThrow(InMemoryMapSizeError);
    await expect(remote(sql, tables, {})).rejects.toThrow(/SIZES_OF_ARRAYS_DONT_MATCH|equal sizes/);
  });

  it.each([
    ['SELECT attributes[ns] AS a FROM ext', 'projection_item'],
    ["SELECT map(1, 'a') AS a FROM ext", 'unsupported_function'],
    ['SELECT id FROM ext ORDER BY attributes', 'order_by_type'],
    // The executor compares these operands as values, a map cell by identity.
    [
      "SELECT CASE map('k', s) WHEN labels THEN 'match' ELSE 'miss' END AS r FROM ext",
      'projection_item',
    ],
    [
      "SELECT caseWithExpression(labels, map('k', 'v'), 'match', 'miss') AS r FROM ext",
      'unsupported_function',
    ],
    ["SELECT labels = map('k', 'v') AS r FROM ext", 'projection_item'],
    ["SELECT isNotDistinctFrom(labels, map('k', 'v')) AS r FROM ext", 'projection_item'],
    ["SELECT labels IN (map('k', 'v')) AS r FROM ext", 'projection_item'],
    ['SELECT id FROM ext WHERE labels IN (SELECT labels FROM ext)', 'where_expression'],
    ["SELECT has(array(labels), map('k', 'v')) AS r FROM ext", 'unsupported_function'],
    ['SELECT DISTINCT labels FROM ext', 'distinct'],
    ['SELECT labels, count() AS n FROM ext GROUP BY labels', 'group_by_expression'],
    ['SELECT l.id AS a FROM ext AS l JOIN ext AS r ON l.labels = r.labels', 'join_on_expression'],
    ['SELECT l.id AS a FROM ext AS l JOIN ext AS r USING (labels)', 'join_using'],
    ['SELECT uniq(labels) AS r FROM ext', 'select_aggregate'],
    ['SELECT count(DISTINCT labels) AS r FROM ext', 'select_aggregate'],
    ['SELECT any(labels) AS r FROM ext', 'select_aggregate'],
    ['SELECT id, count() OVER (PARTITION BY labels) AS r FROM ext', 'window_partition_expression'],
    ['SELECT id FROM ext ORDER BY id LIMIT 1 BY labels', 'statement_kind'],
    // The sorts order a map cell by its string form.
    ["SELECT id FROM ext ORDER BY map('k', s), id", 'order_by_expression'],
    ["SELECT id, map('k', s) AS k FROM ext ORDER BY k", 'order_by_type'],
    ["SELECT id, map('k', s) AS k FROM ext ORDER BY k LIMIT 1 WITH TIES", 'statement_kind'],
    ["SELECT id FROM ext GROUP BY id ORDER BY map('k', toString(id))", 'order_by_type'],
    [
      "SELECT id FROM (SELECT id FROM ext GROUP BY id ORDER BY map('k', toString(id)) LIMIT 1)",
      'order_by_type',
    ],
    [
      "SELECT id FROM ext UNION ALL SELECT id FROM (SELECT id FROM ext GROUP BY id ORDER BY map('k', toString(id)) LIMIT 1)",
      'order_by_type',
    ],
    ["SELECT k FROM (SELECT map('k', s) AS k FROM ext) ORDER BY k", 'order_by_type'],
    ['SELECT argMax(id, labels) AS r FROM ext', 'select_aggregate'],
    ['SELECT max(labels) AS r FROM ext', 'select_aggregate'],
    ['SELECT id, row_number() OVER (ORDER BY labels) AS r FROM ext', 'window_order_expression'],
  ])('%s stays remote', (sql, keyword) => {
    expect(refusal(sql, new Map([['ext', data]]))).toBe(keyword);
  });

  it('a simple CASE over a map stays remote, as ClickHouse compares maps by their entries', async () => {
    // The executor compared the map cells by identity and returned 'miss'.
    const sql = "SELECT CASE labels WHEN map('a', 'x') THEN 'match' ELSE 'miss' END AS r FROM ext";
    const tables = new Map([['ext', input({ labels: [[['a', 'x']]] })]]);
    expect({
      keyword: refusal(sql, tables),
      remote: (await remote(sql, tables, SETTINGS)).toRecords(),
    }).toEqual({ keyword: 'projection_item', remote: [{ r: 'match' }] });
  });

  it('a grouped select ordered by a map stays remote, as ClickHouse orders maps by their entries', async () => {
    // The executor sorted the maps by their string forms, 'a!,b' before 'a,a',
    // and returned the row for id = 2.
    const sql =
      "SELECT id, max(s) AS x FROM ext GROUP BY id ORDER BY map(if(id = 1, 'a', 'a!'), max(s)) LIMIT 1";
    const tables = new Map([['ext', input({ id: [1, 2], s: ['a', 'b'] })]]);
    expect({
      keyword: refusal(sql, tables),
      remote: (await remote(sql, tables, SETTINGS)).toRecords(),
    }).toEqual({ keyword: 'order_by_type', remote: [{ id: 1, x: 'a' }] });
  });

  /** The keyword of the planner's refusal of `sql` under {@link SETTINGS}, or `null` when it plans. */
  function refusal(sql: string, tables: Map<string, Table>): string | null {
    const { plan } = planInMemoryQuery(
      settingsDialect.parseOrThrow(q.uncached, sql),
      inMemorySchemas(tables),
      {},
      settingsDialect,
    );
    return 'remote' in plan ? plan.remote.keyword : null;
  }

  function remote(
    sql: string,
    tables: Map<string, Table>,
    settings: Record<string, string | number>,
  ): Promise<Table> {
    return executeWithExternalTables(
      { query: sql, signal: controller.signal, clickhouse_settings: settings },
      [...tables].map(([name, table]) => dataTableToClickHouseExternal(name, table)),
      createTestConnection(),
      { text: sql, executed: sql },
      { work: { kind: 'panel' } },
    );
  }

  async function expectParity(
    sql: string,
    tables: Map<string, Table>,
    dialect: ClickHouseDialect,
    settings: Record<string, string | number>,
  ): Promise<void> {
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
    const fetched = await remote(sql, tables, settings);
    const records = (table: Table) => table.toRecords().map((row) => JSON.stringify(row));
    expect(records(local)).toEqual(records(fetched));
    // Child field names differ between producers, so only the child types and
    // nullability are compared.
    const shape = (type: object): unknown =>
      'children' in type && Array.isArray(type.children)
        ? {
            ...type,
            children: type.children.map((child: { type: object; nullable: boolean }) => ({
              type: shape(child.type),
              nullable: child.nullable,
            })),
          }
        : type;
    const fields = (table: Table) =>
      table.toArrow().schema.fields.map(({ name, type, nullable }) => ({
        name,
        type: shape(type),
        nullable,
      }));
    expect(fields(local)).toEqual(fields(fetched));
    // The result of the in-memory plan reads back as the planner's map type.
    expect(local.getSchema()).toEqual(fetched.getSchema());
  }
});
