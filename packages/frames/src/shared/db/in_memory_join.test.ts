import { describe, expect, it } from 'vitest';
import { type DataType, float64, int32, int64 } from '@uwdata/flechette';
import { q } from '@noemata/sql/query_node.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { type InMemoryJoin, isInMemoryPlan } from '@noemata/sql/plan/query_plan.ts';
import { Table } from '@noemata/table/table.ts';
import type { InMemoryValueType } from '@noemata/sql/plan/in_memory_type.ts';
import { inMemorySchemas } from './in_memory_schema.ts';
import { executeInMemoryPlan } from './execute_in_memory_plan.ts';
import { executeInMemoryJoin } from './in_memory_join.ts';
import { InMemoryPlanProgram } from './in_memory_plan_program.ts';

const left = Table.fromArrays(
  { k: [1, 1, 2, null], tag: ['a', 'b', 'c', 'd'], v: [4, 5, 6, 7] },
  { types: { k: int32(), v: int32() } },
);
const right = Table.fromArrays(
  { k: [1, 1, 3, null], label: ['x', 'y', 'z', 'n'], v: [4, 9, 6, 7] },
  { types: { k: int32(), v: int32() } },
);
const tables = new Map([
  ['l', left],
  ['r', right],
]);
function planned(sql: string, inputs = tables) {
  return planInMemoryQuery(
    testDialect.parseOrThrow(q.uncached, sql),
    inMemorySchemas(inputs),
    {},
    testDialect,
  );
}
function plan(sql: string, inputs = tables) {
  return planned(sql, inputs).plan;
}
function run(sql: string, inputs = tables) {
  const { plan: result, parameters } = planned(sql, inputs);
  if (!isInMemoryPlan(result)) {
    throw new Error(result.remote.reason);
  }
  return executeInMemoryPlan(structuredClone(result.in_memory), inputs, {
    parameters,
    program: null,
  });
}

describe('in-memory joins', () => {
  it.each([
    ['INNER', 4],
    ['LEFT', 6],
    ['RIGHT', 6],
    ['FULL', 8],
  ])('preserves duplicate matches and unmatched %s rows', (kind, size) => {
    const result = run(`SELECT l.tag, r.label FROM l ALL ${kind} JOIN r ON l.k = r.k`);
    expect(result.numRows).toBe(size);
    expect(result.toRecords().filter(({ tag, label }) => tag !== null && label !== null)).toEqual([
      { tag: 'a', label: 'x' },
      { tag: 'a', label: 'y' },
      { tag: 'b', label: 'x' },
      { tag: 'b', label: 'y' },
    ]);
  });
  it('evaluates residual ON conditions before deciding which outer rows are unmatched', () => {
    expect(
      run('SELECT l.tag, r.label FROM l ALL LEFT JOIN r ON l.k = r.k AND l.v > r.v').toRecords(),
    ).toEqual([
      { tag: 'a', label: null },
      { tag: 'b', label: 'x' },
      { tag: 'c', label: null },
      { tag: 'd', label: null },
    ]);
    expect(
      run('SELECT l.tag, r.label FROM l ALL FULL JOIN r ON l.k = r.k AND l.v > r.v').numRows,
    ).toBe(7);
  });
  it('applies WHERE after null extension and preserves both equal-named key columns', () => {
    expect(
      run(
        'SELECT l.k AS lk, r.k AS rk, l.tag FROM l ALL LEFT JOIN r ON l.k = r.k WHERE r.k IS NULL',
      ).toRecords(),
    ).toEqual([
      { lk: 2, rk: null, tag: 'c' },
      { lk: null, rk: null, tag: 'd' },
    ]);
  });
  it('supports reversed and composite keys', () => {
    expect(
      run('SELECT tag, label FROM l ALL INNER JOIN r ON r.k = l.k AND l.v = r.v').toRecords(),
    ).toEqual([{ tag: 'a', label: 'x' }]);
  });
  it('joins subqueries and recursively joined sources', () => {
    expect(
      run(
        'SELECT a.tag, r.label FROM (SELECT k, tag FROM l WHERE v > 4) AS a ALL INNER JOIN r ON a.k = r.k',
      ).numRows,
    ).toBe(2);
    expect(
      run(
        'SELECT l.tag AS tag, r.label, s.tag AS other FROM l ALL INNER JOIN r ON l.k = r.k ALL INNER JOIN l AS s ON s.k = r.k',
      ).numRows,
    ).toBe(8);
  });
  it('supports CROSS JOIN and empty inputs', () => {
    expect(run('SELECT tag, label FROM l CROSS JOIN r').numRows).toBe(16);
    const empty = new Map([
      ['l', left.slice(0, 0)],
      ['r', right],
    ]);
    expect(run('SELECT tag, label FROM l ALL FULL JOIN r ON l.k = r.k', empty).numRows).toBe(4);
    expect(run('SELECT tag, label FROM l ALL LEFT JOIN r ON l.k = r.k', empty).numRows).toBe(0);
    expect(run('SELECT tag, label FROM l CROSS JOIN r', empty).numRows).toBe(0);
  });
  it('retains bigint precision', () => {
    const input = Table.fromArrays(
      { k: [9007199254740992n, 9007199254740993n] },
      { types: { k: int64() } },
    );
    expect(
      run(
        'SELECT a.k AS ak, b.k AS bk FROM l AS a ALL INNER JOIN r AS b ON a.k = b.k',
        new Map([
          ['l', input],
          ['r', input],
        ]),
      ).toRecords(),
    ).toEqual([
      { ak: 9007199254740992n, bk: 9007199254740992n },
      { ak: 9007199254740993n, bk: 9007199254740993n },
    ]);
  });
  it('feeds joined rows into CASE, grouping and HAVING', () => {
    expect(
      run(
        "SELECT CASE WHEN r.k IS NULL THEN 'missing' ELSE 'matched' END AS state, count(*) AS n FROM l ALL LEFT JOIN r ON l.k = r.k GROUP BY CASE WHEN r.k IS NULL THEN 'missing' ELSE 'matched' END HAVING count(*) > 1 ORDER BY n DESC",
      ).toRecords(),
    ).toEqual([
      { state: 'matched', n: 4n },
      { state: 'missing', n: 2n },
    ]);
  });
  it('refuses floating and mixed physical key types', () => {
    const floating = Table.fromArrays({ k: [-0, 0] }, { types: { k: float64() } });
    const narrow = Table.fromArrays({ k: [0, 1] }, { types: { k: int32() } });
    const sql = 'SELECT l.k AS lk FROM l ALL INNER JOIN r ON l.k = r.k';
    expect(
      plan(
        sql,
        new Map([
          ['l', floating],
          ['r', floating],
        ]),
      ),
    ).toHaveProperty('remote');
    expect(
      plan(
        sql,
        new Map([
          ['l', narrow],
          ['r', floating],
        ]),
      ),
    ).toHaveProperty('remote');
  });
  it.each([
    'SELECT k FROM l ALL INNER JOIN r ON l.k = r.k',
    'SELECT l.k FROM l ALL INNER JOIN r ON l.k = r.k',
    'SELECT 0 AS v, CASE WHEN v > 0 THEN 1 ELSE 0 END AS other FROM l',
    'SELECT 0 AS v, v AS other FROM l',
    'SELECT missing.k FROM l ALL INNER JOIN r ON l.k = r.k',
    'SELECT l.tag FROM l ALL INNER JOIN remote ON l.k = remote.k',
    'SELECT l.tag FROM l ALL INNER JOIN r ON l.v > r.v',
    'SELECT l.tag FROM l ALL INNER JOIN r ON l.k = r.k OR l.v = r.v',
    'SELECT l.tag FROM l ANY INNER JOIN r ON l.k = r.k',
    'SELECT l.tag FROM l ALL INNER JOIN r USING(k)',
    'SELECT * FROM l ALL INNER JOIN r ON l.k = r.k',
    'SELECT l.tag FROM l ALL INNER JOIN r FINAL ON l.k = r.k',
    'SELECT l.tag FROM l ALL INNER JOIN r ON l.k = r.k AND unknown(r.v)',
  ])('refuses unsupported joins: %s', (sql) => {
    expect(plan(sql)).toHaveProperty('remote');
  });
});

describe('in-memory join keys', () => {
  const rowIndex: InMemoryValueType = {
    value: { integer: { bits: 32, signed: true } },
    nullable: true,
  };
  const FLOAT = {
    arrow: float64(),
    type: { value: { float: { bits: 64 } }, nullable: true },
  } satisfies KeyType;
  const BIGINT = {
    arrow: int64(),
    type: { value: { integer: { bits: 64, signed: true } }, nullable: true },
  } satisfies KeyType;
  interface KeyType {
    arrow: DataType;
    type: InMemoryValueType;
  }

  /** Joins on one key column and returns the `[left row, right row]` pair of each output row. */
  function pairs(
    left: { keys: unknown[]; type: KeyType },
    right: { keys: unknown[]; type: KeyType },
    options: { kind: InMemoryJoin<number>['kind']; nullsEqual: boolean },
  ) {
    const side = ({ keys, type }: { keys: unknown[]; type: KeyType }) =>
      Table.fromArrays(
        { i: keys.map((_, i) => i), k: keys },
        { types: { i: int32(), k: type.arrow } },
      );
    const column = (ref: string, type: InMemoryValueType) => ({
      name: ref,
      qualifier: null,
      ref,
      type,
      unmatched: null,
    });
    const source = { external_table: { name: 't', alias: null } };
    const operation: InMemoryJoin<number> = {
      kind: options.kind,
      left: source,
      right: source,
      keys: [{ left: 1, right: 1, nulls_equal: options.nullsEqual }],
      predicate: null,
      columns: [
        column('li', rowIndex),
        column('lk', left.type.type),
        column('ri', rowIndex),
        column('rk', right.type.type),
      ],
    };
    return executeInMemoryJoin(operation, side(left), side(right), new InMemoryPlanProgram())
      .toRecords()
      .map(({ li, ri }) => [li, ri]);
  }

  const floats = {
    left: { keys: [1, NaN, -0, null, 2.5], type: FLOAT },
    right: { keys: [NaN, 0, null, 1, 2.5, 1], type: FLOAT },
  };
  it('never matches NaN, matches -0 with 0, and matches NULL only for null-safe keys', () => {
    expect({
      inner: pairs(floats.left, floats.right, { kind: 'inner', nullsEqual: false }),
      nullSafe: pairs(floats.left, floats.right, { kind: 'inner', nullsEqual: true }),
      full: pairs(floats.left, floats.right, { kind: 'full', nullsEqual: false }),
    }).toEqual({
      inner: [
        [0, 3],
        [0, 5],
        [2, 1],
        [4, 4],
      ],
      nullSafe: [
        [0, 3],
        [0, 5],
        [2, 1],
        [3, 2],
        [4, 4],
      ],
      full: [
        [0, 3],
        [0, 5],
        [1, null],
        [2, 1],
        [3, null],
        [4, 4],
        [null, 0],
        [null, 2],
      ],
    });
  });
  it('matches numbers and bigints with the same integer value', () => {
    expect(
      pairs(
        { keys: [2 ** 53, 2 ** 60, 1.5, 1, -3], type: FLOAT },
        { keys: [2n ** 53n, 2n ** 53n + 1n, 2n ** 60n, 1n, -3n, 2n], type: BIGINT },
        { kind: 'left', nullsEqual: false },
      ),
    ).toEqual([
      [0, 0],
      [1, 2],
      [2, null],
      [3, 3],
      [4, 4],
    ]);
  });
});
