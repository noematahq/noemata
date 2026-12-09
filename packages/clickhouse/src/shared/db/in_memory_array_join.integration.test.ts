import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bool, float64, int32, list, utf8, Table as ArrowTable } from '@uwdata/flechette';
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

/** A table whose scalar columns are non-nullable; `tags` and `n` cells may be NULL. */
function input(values: Record<string, unknown[]>): Table {
  const table = Table.fromArrays(values, {
    types: {
      id: int32(),
      name: utf8(),
      tags: list(utf8()),
      n: list(int32()),
      h: list(float64()),
      flags: list(bool()),
    },
  });
  const arrow = table.toArrow();
  return Table.fromArrow(
    new ArrowTable(
      {
        ...arrow.schema,
        fields: arrow.schema.fields.map((field) => ({
          ...field,
          nullable: field.name === 'tags' || field.name === 'n',
        })),
      },
      arrow.children,
    ),
  );
}

const data = input({
  id: [1, 2, 3, 4],
  name: ['a', 'b', 'c', 'd'],
  tags: [['x', 'y'], [], null, ['y', null, 'y']],
  n: [[1, 2], [3], [], null],
  h: [[1.5, Number.NaN], [-0], [], [2]],
  flags: [[true], [false, true], [], [false]],
});

describe('has and arrayJoin match ClickHouse', () => {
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
    // Compare strings, including a NULL element, needle, and array cell.
    "SELECT id, has(tags, 'y') AS a, has(tags, NULL) AS b, has(tags, name) AS c, has(tags, '') AS d FROM ext ORDER BY id",
    // Compare integers of different widths and integers with floats.
    'SELECT id, has(n, 2) AS a, has(n, id) AS b, has(n, 3.0) AS c FROM ext ORDER BY id',
    // Int64 list elements compare exactly with integers of any width.
    'SELECT id, has(array(toInt64(id) + 9007199254740992), 9007199254740993) AS a, has(array(toInt64(id) - 2), -1) AS b, has(array(toInt64(id)), toInt64(id)) AS c FROM ext ORDER BY id',
    // NaN matches no element; -0 matches 0.
    'SELECT id, has(h, 0 / 0) AS a, has(h, 0) AS b, has(h, 1.5) AS c, has(h, id) AS d FROM ext ORDER BY id',
    'SELECT id, has(flags, true) AS a, has(array(), id) AS b, has(array(id, 7), 7) AS c FROM ext ORDER BY id',
    "SELECT id FROM ext WHERE has(tags, 'y') ORDER BY id",
    // ClickHouse reads a NULL list cell as an empty array before any function sees it.
    'SELECT id, arrayJoin(arrayConcat(tags, array(name))) AS t FROM ext',
    "SELECT id, has(arrayConcat(tags, array('q')), 'q') AS a, has(arraySlice(tags, 2), 'y') AS b FROM ext ORDER BY id",
    'SELECT id, arrayJoin(coalesce(tags, array(name))) AS t FROM ext',
    'SELECT id, isNull(tags) AS a, coalesce(tags, array(name)) AS b FROM ext ORDER BY id',
    'SELECT count(tags) AS c, count() AS n FROM ext',
    // Return one row per element and drop rows with empty or NULL arrays.
    'SELECT id, arrayJoin(tags) AS tag FROM ext',
    'SELECT id, arrayJoin(n) AS v, name FROM ext',
    'SELECT arrayJoin(array(toInt64(id), toInt64(id) * 1000000000000)) AS v, id FROM ext',
    'SELECT id, arrayJoin(array(id, id * 10)) AS v FROM ext',
    'SELECT id, arrayJoin(flags) AS f FROM ext',
    // Reading the same call twice performs one array join.
    'SELECT id, arrayJoin(n) AS a, arrayJoin(n) + 1 AS b FROM ext',
    "SELECT id, concat(arrayJoin(tags), '!') AS t FROM ext",
    // WHERE filters source rows, or expanded rows when its predicate reads the element.
    'SELECT id, arrayJoin(n) AS v FROM ext WHERE id > 1',
    'SELECT id FROM ext WHERE arrayJoin(n) > 1',
    'SELECT id, arrayJoin(n) AS v FROM ext WHERE arrayJoin(n) = 1',
    // Windows run over source rows unless they read the element.
    'SELECT id, arrayJoin(n) AS v, count() OVER (PARTITION BY id) AS c FROM ext',
    'SELECT id, arrayJoin(n) AS v, count() OVER (PARTITION BY arrayJoin(n)) AS c FROM ext ORDER BY id, v',
    'SELECT id, arrayJoin(n) AS v, count() OVER () AS c FROM ext WHERE arrayJoin(n) < 3',
    // Group by the element through its alias or directly.
    'SELECT arrayJoin(tags) AS tag, count() AS n FROM ext GROUP BY tag ORDER BY tag',
    "SELECT id, count() AS n FROM ext WHERE arrayJoin(tags) = name OR arrayJoin(tags) = 'y' GROUP BY id ORDER BY id",
    // A subquery's array join.
    'SELECT v FROM (SELECT arrayJoin(n) AS v FROM ext) WHERE v > 1 ORDER BY v',
  ])('%s', async (sql) => {
    await expectParity(sql, new Map([['ext', data]]), clickhouseDialect, {});
  });

  it.each([
    "SELECT max(has(tags, 'x')) AS a, count() AS n FROM ext",
    'SELECT arrayJoin(n) AS v, sum(id) AS s FROM ext GROUP BY v HAVING v > 1 ORDER BY v',
    'SELECT count() AS rows, sum(arrayJoin(n)) AS s FROM ext',
    // An aggregate read only by HAVING expands rows before aggregation.
    'SELECT id % 2 AS k, count() AS c FROM ext GROUP BY k HAVING sum(arrayJoin(n)) > 0 ORDER BY k',
    // Test a scalar WITH binding and an array join over join columns.
    'WITH arrayJoin(n) AS v SELECT id, v FROM ext',
    'SELECT e.id AS id, arrayJoin(f.tags) AS tag FROM ext AS e INNER JOIN ext AS f ON e.id = f.id',
  ])('%s with explicit aggregate, join and WITH settings', async (sql) => {
    const settings = {
      aggregate_functions_null_for_empty: 0,
      join_default_strictness: 'ALL',
      enable_global_with_statement: 1,
    };
    await expectParity(sql, new Map([['ext', data]]), new ClickHouseDialect(settings), settings);
  });

  it.each([
    ['SELECT id, arrayJoin(tags) AS a, arrayJoin(n) AS b FROM ext', 'array_join_arrays', []],
    ['SELECT id, has(h, toInt64(id)) AS a FROM ext', 'select_expression', ['has_int64_float']],
    ['SELECT id FROM ext GROUP BY id HAVING arrayJoin(n) = 1', 'having_expression', []],
    ['SELECT id, arrayJoin(array()) AS a FROM ext', 'array_join_array', []],
  ])('%s stays remote', (sql, keyword, refusals) => {
    const { plan } = planInMemoryQuery(
      clickhouseDialect.parseOrThrow(q.uncached, sql),
      inMemorySchemas(new Map([['ext', data]])),
      {},
      clickhouseDialect,
    );
    expect(
      'remote' in plan ? { keyword: plan.remote.keyword, refusals: plan.remote.refusals } : plan,
    ).toEqual({ keyword, refusals });
  });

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
    const remote = await executeWithExternalTables(
      { query: sql, signal: controller.signal, clickhouse_settings: settings },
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
            typeof value === 'bigint'
              ? `${value}n`
              : ArrayBuffer.isView(value)
                ? Array.from(value as unknown as ArrayLike<unknown>)
                : value,
          ),
        );
    expect(records(local)).toEqual(records(remote));
    const fields = (table: Table) =>
      table.toArrow().schema.fields.map(({ name, type, nullable }) => ({ name, type, nullable }));
    expect(fields(local)).toEqual(fields(remote));
  }
});
