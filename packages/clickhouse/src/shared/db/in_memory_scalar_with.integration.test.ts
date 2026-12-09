import { afterAll, describe, expect, it } from 'vitest';
import { int32 } from '@uwdata/flechette';
import { q } from '@noemata/sql/query_node.ts';
import { ClickHouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { CLICKHOUSE_PINNED_SETTINGS } from '@noemata/clickhouse-sql/pinned_settings.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { isInMemoryPlan } from '@noemata/sql/plan/query_plan.ts';
import { executeInMemoryPlan } from '@noemata/frames/shared/db/execute_in_memory_plan.ts';
import { inMemorySchemas } from '@noemata/frames/shared/db/in_memory_schema.ts';
import { Table } from '@noemata/table/table.ts';
import { createTestConnection } from '../testing/test_client.ts';
import { dataTableToClickHouseExternal } from './clickhouse_external_table.ts';
import { executeWithExternalTables } from './execute_with_external_tables.ts';

const input = Table.fromArrays(
  { v: [1, 2, null, 4], k: ['a', 'a', 'b', 'b'] },
  { types: { v: int32() } },
);
const dim = Table.fromArrays({ k: ['a', 'b'], label: ['A', 'B'] });
const tables = new Map([
  ['ext', input],
  ['dim', dim],
]);
const controller = new AbortController();
afterAll(() => controller.abort());

describe.each([0, 1] as const)('scalar WITH with global visibility %s', (globalWith) => {
  const dialect = new ClickHouseDialect({
    ...CLICKHOUSE_PINNED_SETTINGS,
    enable_global_with_statement: globalWith,
  });
  it.each([
    'WITH 2 AS x SELECT x FROM ext',
    'WITH 2 AS x, x + 1 AS y SELECT y AS value FROM ext',
    'WITH x + 1 AS y, 2 AS x SELECT y FROM ext',
    'WITH v + 1 AS x SELECT x FROM ext',
    'WITH 2 AS x SELECT v FROM ext WHERE v > x ORDER BY v',
    'WITH sum(v) AS total SELECT k, total FROM ext GROUP BY k ORDER BY k',
    'WITH v + 1 AS x SELECT k, sum(x) AS total FROM ext GROUP BY k ORDER BY k',
    'WITH 2 AS x SELECT k, count(*) FILTER (WHERE v > x) AS n FROM ext GROUP BY k ORDER BY k',
    'WITH sum(v) AS total SELECT k, total FROM ext GROUP BY k HAVING total > 1 ORDER BY total',
    'WITH coalesce(v, 0) AS x SELECT x, count(*) AS n FROM ext GROUP BY x ORDER BY x',
    'WITH 2 AS x SELECT * FROM (WITH 4 AS x SELECT x AS value FROM ext)',
    'WITH toInt64(1 / 0) AS unused SELECT v FROM ext',
    // A binding the select declares, named like a column of its unaliased
    // subquery: `*` returns the column, and a named reference reads the binding.
    'WITH 42 AS v SELECT * FROM (SELECT k, v FROM ext)',
    'WITH 42 AS v SELECT k, v FROM (SELECT k, v FROM ext) ORDER BY k',
    'WITH 42 AS v SELECT * FROM (SELECT k, v FROM ext) WHERE v = 42 ORDER BY k',
    'WITH 42 AS v SELECT *, 1 AS one FROM (SELECT k, v FROM ext)',
    ...(globalWith === 1
      ? [
          'WITH 2 AS x SELECT * FROM (SELECT x AS value FROM ext)',
          'WITH 2 AS x, x + 1 AS y SELECT * FROM (WITH 4 AS x SELECT y AS value FROM ext)',
          'WITH v + 1 AS x SELECT * FROM (SELECT x AS value FROM ext)',
          // A binding inherited from an enclosing select and named like a
          // source column: every reference reads the column, including one
          // inside another binding's body, and `*` keeps the column's name.
          'WITH 42 AS v, v + 1 AS y SELECT * FROM (SELECT y AS value FROM ext)',
          'WITH 42 AS v SELECT * FROM (SELECT * FROM ext AS x)',
          'WITH 42 AS v SELECT * FROM (SELECT *, v AS w FROM ext)',
          'WITH 42 AS v SELECT * FROM (SELECT k, v FROM ext WHERE v > 1 ORDER BY v)',
          'WITH 42 AS v SELECT * FROM (SELECT k, sum(v) AS s FROM ext GROUP BY k ORDER BY k)',
          'WITH count() AS v SELECT * FROM (SELECT k, v FROM ext ORDER BY k, v)',
          // The shape a view compiles a query over a context table to: the
          // prelude binds view aggregates whose names the context table
          // carries as columns, over columns it does not have.
          "WITH max(missing) AS v, countIf(missing > 0) AS n SELECT * FROM (SELECT k, v FROM ext WHERE k = 'b' ORDER BY v DESC LIMIT 1)",
          // A join column named like an inherited binding reads the column too.
          'WITH 42 AS label SELECT * FROM (SELECT e.v, label FROM ext AS e INNER JOIN dim AS d ON e.k = d.k ORDER BY e.v)',
          "WITH 42 AS label SELECT * FROM (SELECT e.v, label = 'A' AS is_a FROM ext AS e INNER JOIN dim AS d ON e.k = d.k ORDER BY e.v)",
          // A SELECT alias of the nested select shadows an inherited binding with its name.
          'WITH 42 AS n SELECT * FROM (SELECT k, count() AS n FROM ext GROUP BY k ORDER BY k)',
          'WITH 42 AS n SELECT * FROM (SELECT k, count() AS n FROM ext GROUP BY k HAVING n > 1 ORDER BY k)',
          'WITH 42 AS x SELECT * FROM (SELECT x AS x, k FROM ext)',
          // So does one read by a join's ON condition.
          "WITH 'A' AS label SELECT * FROM (SELECT e.v FROM ext AS e INNER JOIN dim AS d ON e.k = d.k AND label = 'A' ORDER BY e.v)",
        ]
      : []),
  ])('%s', async (sql) => {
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
    const executed = `${sql} SETTINGS enable_global_with_statement = ${globalWith}`;
    const remote = await executeWithExternalTables(
      { query: executed, signal: controller.signal },
      [dataTableToClickHouseExternal('ext', input), dataTableToClickHouseExternal('dim', dim)],
      createTestConnection(),
      { text: sql, executed },
      { work: { kind: 'panel' } },
    );
    expect(local.toRecords()).toEqual(remote.toRecords());
    expect(inMemorySchemas(new Map([['result', local]]))).toEqual(
      inMemorySchemas(new Map([['result', remote]])),
    );
  });
});

describe('ORDER BY a scalar WITH binding', () => {
  const dialect = new ClickHouseDialect(CLICKHOUSE_PINNED_SETTINGS);

  // ClickHouse orders by the binding, which the in-memory sort cannot read.
  it('refuses one named like a source column', () => {
    const sql = 'WITH 42 AS v SELECT k FROM (SELECT k, v FROM ext) ORDER BY v DESC, k';
    expect(
      planInMemoryQuery(dialect.parseOrThrow(q.uncached, sql), inMemorySchemas(tables), {}, dialect)
        .plan,
    ).toEqual({
      remote: {
        keyword: 'order_by_scalar_with',
        reason: 'ORDER BY a scalar WITH binding is not supported in memory',
        refusals: [],
      },
    });
  });
});

describe('scalar WITH bindings named like join columns', () => {
  const dialect = new ClickHouseDialect(CLICKHOUSE_PINNED_SETTINGS);
  const plan = (sql: string) =>
    planInMemoryQuery(dialect.parseOrThrow(q.uncached, sql), inMemorySchemas(tables), {}, dialect)
      .plan;
  const join = 'SELECT e.v, label FROM ext AS e INNER JOIN dim AS d ON e.k = d.k';

  // ClickHouse returns a star column named like a binding of the same select
  // as `d.label`, so the planner refuses rather than name it `label`.
  it('refuses one declared by the select that reads the join', () => {
    expect(isInMemoryPlan(plan(join))).toBe(true);
    expect(plan(`WITH 42 AS label ${join}`)).toEqual({
      remote: {
        keyword: 'scalar_with_column_conflict',
        reason:
          'a scalar WITH binding named like a column of a named FROM source is not supported in memory',
        refusals: [],
      },
    });
  });
});
