import { describe, expect, it, vi } from 'vitest';
import { int32, int64 } from '@uwdata/flechette';
import { q } from '@noemata/sql/query_node.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { isInMemoryPlan } from '@noemata/sql/plan/query_plan.ts';
import { Table } from '@noemata/table/table.ts';
import { inMemorySchemas } from './in_memory_schema.ts';
import { executeInMemoryPlan } from './execute_in_memory_plan.ts';
import { compileInMemoryExpression } from './in_memory_expression.ts';

const data = Table.fromArrays(
  {
    id: [1, 2, 3, 4],
    score: [10, null, 40, 5],
    state: ['ok', 'bad', null, 'ok'],
    wide: [1n, 2n, 3n, 4n],
  },
  { types: { id: int32(), score: int32(), wide: int64() } },
);
const tables = new Map([['t', data]]);
function planned(sql: string) {
  return planInMemoryQuery(
    testDialect.parseOrThrow(q.uncached, sql),
    inMemorySchemas(tables),
    {},
    testDialect,
  );
}
function plan(sql: string) {
  return planned(sql).plan;
}
function run(sql: string) {
  const { plan: result, parameters } = planned(sql);
  if (!isInMemoryPlan(result)) {
    throw new Error(result.remote.reason);
  }
  return executeInMemoryPlan(structuredClone(result.in_memory), tables, {
    parameters,
    program: null,
  });
}

describe('CASE execution', () => {
  it.each([
    [
      "CASE WHEN score >= 20 THEN 'high' WHEN score IS NULL THEN 'missing' ELSE 'low' END",
      ['low', 'missing', 'high', 'low'],
    ],
    ["CASE state WHEN 'ok' THEN 1 WHEN 'bad' THEN 2 END", [1, 2, null, 1]],
    ["CASE state WHEN NULL THEN 'match' ELSE 'other' END", ['other', 'other', 'match', 'other']],
    ['CASE WHEN score > 20 THEN 1 END', [null, null, 1, null]],
    ['CASE WHEN score > 20 THEN NULL END', [null, null, null, null]],
    ["if(score > 20, 'high', 'low')", ['low', 'low', 'high', 'low']],
    [
      "multiIf(score > 20, 'high', score IS NULL, 'missing', 'low')",
      ['low', 'missing', 'high', 'low'],
    ],
    ['CASE WHEN score IS NULL THEN 0 ELSE wide END', [1n, 0n, 3n, 4n]],
    [
      "CASE WHEN id = 1 THEN CASE WHEN score > 0 THEN 'yes' ELSE 'no' END ELSE 'other' END",
      ['yes', 'other', 'other', 'other'],
    ],
  ])('%s', (expression, expected) => {
    expect(run(`SELECT ${expression} AS result FROM t`).toRecords()).toEqual(
      expected.map((result) => ({ result })),
    );
  });

  it('filters and sorts computed aliases before projecting and slicing', () => {
    expect(
      run(
        "SELECT CASE WHEN score > 20 THEN 'z' ELSE 'a' END AS bucket, id FROM t WHERE id > 1 ORDER BY bucket DESC, id LIMIT 2",
      ).toRecords(),
    ).toEqual([
      { bucket: 'z', id: 3 },
      { bucket: 'a', id: 2 },
    ]);
    expect(
      run('SELECT id FROM t WHERE CASE WHEN score > 20 THEN 1 ELSE 0 END').toRecords(),
    ).toEqual([{ id: 3 }]);
  });

  it('evaluates the simple operand once and only reads the selected result', () => {
    const id = vi.spyOn(data.getChild('id').toArrow(), 'at');
    const score = vi.spyOn(data.getChild('score').toArrow(), 'at');
    const wide = vi.spyOn(data.getChild('wide').toArrow(), 'at');
    try {
      const evaluate = compileInMemoryExpression(
        {
          case: {
            nulls_equal: false,
            operand: { column: { ref: 0 } },
            branches: [{ when: { literal: { value: 1, id: null } }, then: { column: { ref: 1 } } }],
            otherwise: { column: { ref: 3 } },
          },
        },
        data,
        [],
      );
      expect(evaluate(0)).toBe(10);
      expect(id).toHaveBeenCalledTimes(1);
      expect(score).toHaveBeenCalledTimes(1);
      expect(wide).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it.each([
    'CASE WHEN true THEN 1 ELSE unknown(id) END',
    "CASE WHEN true THEN 'text' ELSE 1 END",
    'CASE WHEN missing > 1 THEN 1 ELSE 0 END',
  ])('refuses every unsupported branch: %s', (expression) => {
    expect(plan(`SELECT ${expression} AS result FROM t`)).toHaveProperty('remote');
  });

  it('plans a mixed Int64/Float64 CASE as Float64', () => {
    // ClickHouse silently widens the integer branch to Float64. The
    // planner matches: the CASE result types as Float64 rather than
    // refusing on an int64/float64 mismatch.
    const rows = run(
      'SELECT CAST(CASE WHEN score >= 20 THEN wide ELSE 1.0 END AS Float64) AS f FROM t ORDER BY id',
    ).toRecords();
    expect(rows).toEqual([{ f: 1 }, { f: 1 }, { f: 3 }, { f: 1 }]);
  });
});
