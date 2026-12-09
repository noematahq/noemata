import { describe, expect, it, vi } from 'vitest';
import { int32, int64 } from '@uwdata/flechette';
import { ClickHouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { CLICKHOUSE_PINNED_SETTINGS } from '@noemata/clickhouse-sql/pinned_settings.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { isInMemoryPlan } from '@noemata/sql/plan/query_plan.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import { q } from '@noemata/sql/query_node.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { Table } from '@noemata/table/table.ts';
import { inMemorySchemas } from './in_memory_schema.ts';
import { executeInMemoryPlan } from './execute_in_memory_plan.ts';
import { compileInMemoryExpression } from './in_memory_expression.ts';

const data = Table.fromArrays(
  { k: ['a', null, null, 'b'], v: [10, 20, null, 5], wide: [1n, 9007199254740993n, null, 0n] },
  { types: { v: int32(), wide: int64() } },
);
const tables = new Map([['t', data]]);
function planned(
  sql: string,
  inputs: Map<string, Table> = tables,
  dialect: QueryDialect = testDialect,
) {
  return planInMemoryQuery(
    dialect.parseOrThrow(q.uncached, sql),
    inMemorySchemas(inputs),
    {},
    dialect,
  );
}
function plan(sql: string) {
  return planned(sql).plan;
}
function run(
  sql: string,
  inputs: Map<string, Table> = tables,
  dialect: QueryDialect = testDialect,
) {
  const { plan: result, parameters } = planned(sql, inputs, dialect);
  if (!isInMemoryPlan(result)) {
    throw new Error(result.remote.reason);
  }
  return executeInMemoryPlan(structuredClone(result.in_memory), inputs, {
    parameters,
    program: null,
  }).toRecords();
}

describe('cursor scalar and aggregate operations', () => {
  it('matches NULL join keys without changing ordinary equality', () => {
    expect(
      run('SELECT a.k AS k FROM t AS a ALL INNER JOIN t AS b ON a.k IS NOT DISTINCT FROM b.k'),
    ).toEqual([{ k: 'a' }, { k: null }, { k: null }, { k: null }, { k: null }, { k: 'b' }]);
    expect(run('SELECT a.k AS k FROM t AS a ALL INNER JOIN t AS b ON a.k = b.k')).toEqual([
      { k: 'a' },
      { k: 'b' },
    ]);
  });
  it('keeps the newest boundary in each NULL-safe group', () => {
    expect(run('SELECT k, max(v) AS cursor FROM t GROUP BY k HAVING max(v) > 5')).toEqual([
      { k: 'a', cursor: 10 },
      { k: null, cursor: 20 },
    ]);
    expect(run('SELECT max(v) AS cursor FROM t WHERE v > 100')).toEqual([{ cursor: null }]);
  });
  it('preserves bigint addition and COALESCE results', () => {
    expect(run('SELECT COALESCE(wide, 0) + 1 AS value FROM t')).toEqual([
      { value: 2n },
      { value: 9007199254740994n },
      { value: 1n },
      { value: 1n },
    ]);
  });
  it('does not evaluate later COALESCE arguments after a present value', () => {
    const column = vi.spyOn(data.getChild('wide').toArrow(), 'at');
    try {
      const evaluate = compileInMemoryExpression(
        {
          coalesce: { expressions: [{ literal: { value: 1, id: null } }, { column: { ref: 2 } }] },
        },
        data,
        [],
      );
      expect(evaluate(0)).toBe(1);
      expect(column).not.toHaveBeenCalled();
    } finally {
      column.mockRestore();
    }
  });
  it.each([
    "SELECT k IN ('a', unsupported(k)) AS value FROM t",
    'SELECT v IN (1, v) AS value FROM t',
    'SELECT v IN (SELECT v FROM t) AS value FROM t',
    "SELECT v IN ('1', '2') AS value FROM t",
    'SELECT v IN (1.5, 2.5) AS value FROM t',
    'SELECT coalesce(v, unsupported(v)) AS value FROM t',
    'SELECT coalesce(DISTINCT v, 0) AS value FROM t',
    'SELECT coalesce(v, 0) OVER () AS value FROM t',
    'SELECT MULTIIF(v > 1, 1, 0) AS value FROM t',
    'SELECT PLUS(v, 1) AS value FROM t',
    'SELECT plus(v, 1, 2) AS value FROM t',
    'SELECT equals(v, 1, 2) AS value FROM t',
    'SELECT if(v, 1, 0) AS value FROM t',
    'SELECT ISNOTDISTINCTFROM(v, 1) AS value FROM t',
    'SELECT max(DISTINCT v) AS value FROM t',
    'SELECT max(max(v)) AS value FROM t',
    'SELECT 1.0 IS NOT DISTINCT FROM 1.0 AS value FROM t',
  ])('refuses unsupported semantics: %s', (sql) => {
    expect(plan(sql)).toHaveProperty('remote');
  });
  it('matches no row with an integer item outside the operand type', () => {
    expect(run('SELECT v IN (4294967296, 5) AS value FROM t')).toEqual([
      { value: 0 },
      { value: 0 },
      { value: null },
      { value: 1 },
    ]);
  });
  // No dialect with statement ASTs plans the `unknown` mode, so the test compiles the expression.
  it.each([
    { negated: false, hasNull: false },
    { negated: true, hasNull: false },
    { negated: false, hasNull: true },
    { negated: true, hasNull: true },
  ])(
    'evaluates IN with the unknown NULL mode by the standard rules: %j',
    ({ negated, hasNull }) => {
      const evaluate = compileInMemoryExpression(
        {
          in: {
            expression: { column: { ref: 0 } },
            items: (hasNull ? ['a', null] : ['a']).map((value) => ({
              literal: { value, id: null },
            })),
            nulls: 'unknown',
            negated,
          },
        },
        data,
        [],
      );
      expect([0, 1, 2, 3].map((row) => evaluate(row))).toEqual([
        !negated,
        null,
        null,
        hasNull ? null : negated,
      ]);
    },
  );
  it('returns the MAX of no rows by aggregate_functions_null_for_empty', () => {
    const maximum = (setting: 0 | 1) =>
      run(
        'SELECT max(1) AS value FROM t WHERE v > 100',
        tables,
        new ClickHouseDialect({
          ...CLICKHOUSE_PINNED_SETTINGS,
          aggregate_functions_null_for_empty: setting,
        }),
      );
    expect({ null_for_empty: maximum(1), value_for_empty: maximum(0) }).toEqual({
      null_for_empty: [{ value: null }],
      value_for_empty: [{ value: 0 }],
    });
  });
});
