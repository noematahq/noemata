import { describe, expect, it } from 'vitest';
import { bool, float32, float64, int32, int64, uint8, uint64 } from '@uwdata/flechette';
import { q } from '@noemata/sql/query_node.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { isInMemoryPlan } from '@noemata/sql/plan/query_plan.ts';
import { Table } from '@noemata/table/table.ts';
import { inMemorySchemas } from './in_memory_schema.ts';
import { executeInMemoryPlan } from './execute_in_memory_plan.ts';

const data = Table.fromArrays(
  { k: [1, 1, 2, null, null], v: [1n, null, 9007199254740993n, null, 2n] },
  { types: { k: int32(), v: int64() } },
);
function planned(sql: string, input = data) {
  return planInMemoryQuery(
    testDialect.parseOrThrow(q.uncached, sql),
    inMemorySchemas(new Map([['t', input]])),
    {},
    testDialect,
  );
}
function plan(sql: string, input = data) {
  return planned(sql, input).plan;
}
function run(sql: string, input = data) {
  const { plan: result, parameters } = planned(sql, input);
  if (!isInMemoryPlan(result)) {
    throw new Error(result.remote.reason);
  }
  return executeInMemoryPlan(structuredClone(result.in_memory), new Map([['t', input]]), {
    parameters,
    program: null,
  });
}

describe('grouping and HAVING', () => {
  it('filters rows before grouping, then filters groups before sorting and slicing', () => {
    expect(
      run(
        'SELECT k, count(*) AS n, count(v) AS present FROM t WHERE k IS NOT NULL GROUP BY k HAVING count(*) >= 1 ORDER BY n DESC LIMIT 1',
      ).toRecords(),
    ).toEqual([{ k: 1, n: 2n, present: 1n }]);
  });
  it('groups NULL keys together and ignores NULL count arguments', () => {
    expect(
      run('SELECT k, count(*) AS n, count(v) AS present FROM t GROUP BY k').toRecords(),
    ).toEqual([
      { k: 1, n: 2n, present: 1n },
      { k: 2, n: 1n, present: 1n },
      { k: null, n: 2n, present: 1n },
    ]);
  });
  it('widens and groups sums while ignoring NULL arguments', () => {
    expect(run('SELECT k, sum(v) AS total FROM t GROUP BY k').toRecords()).toEqual([
      { k: 1, total: 1n },
      { k: 2, total: 9007199254740993n },
      { k: null, total: 2n },
    ]);
    const values = Table.fromArrays(
      { integer: [1, 2], float: [1.25, 2.5], flag: [true, false] },
      { types: { integer: int32(), float: float32(), flag: bool() } },
    );
    expect(
      run('SELECT sum(integer) AS i, sum(float) AS f, sum(flag) AS b FROM t', values).toRecords(),
    ).toEqual([{ i: 3n, f: 3.75, b: 1n }]);
  });
  it('uses ClickHouse empty-input values and wraps 64-bit integer overflow', () => {
    const unsigned = Table.fromArrays(
      { value: [(1n << 64n) - 1n, 1n] },
      { types: { value: uint64() } },
    );
    const signed = Table.fromArrays(
      { value: [(1n << 63n) - 1n, 1n] },
      { types: { value: int64() } },
    );
    expect(run('SELECT sum(value) AS total FROM t', unsigned).toRecords()).toEqual([{ total: 0n }]);
    expect(run('SELECT sum(value) AS total FROM t', signed).toRecords()).toEqual([
      { total: -(1n << 63n) },
    ]);
    expect(
      run('SELECT sum(coalesce(value, 0)) AS total FROM t', unsigned.slice(0, 0)).toRecords(),
    ).toEqual([{ total: 0n }]);
    expect(run('SELECT sum(v) AS total FROM t', data.slice(0, 0)).toRecords()).toEqual([
      { total: null },
    ]);
    const allNull = Table.fromArrays({ value: [null, null] }, { types: { value: int64() } });
    expect(run('SELECT sum(value) AS total FROM t', allNull).toRecords()).toEqual([
      { total: null },
    ]);
    expect(
      run(
        'SELECT value, sum(value) AS total FROM t GROUP BY value',
        allNull.slice(0, 0),
      ).toRecords(),
    ).toEqual([]);
  });
  it('retains hidden aggregates and shares equivalent calls across clauses', () => {
    const result = plan('SELECT k FROM t GROUP BY k HAVING count(v) > 0 ORDER BY count(v) DESC');
    expect(
      isInMemoryPlan(result) &&
        result.in_memory.operations.find((op) => 'aggregate' in op)?.aggregate.aggregates.length,
    ).toBe(1);
    expect(
      run('SELECT k FROM t GROUP BY k HAVING count(*) > 1 ORDER BY count(*) DESC').toRecords(),
    ).toEqual([{ k: 1 }, { k: null }]);
  });
  it('evaluates CASE over aggregates and supports ClickHouse HAVING aliases', () => {
    expect(
      run(
        "SELECT CASE WHEN count(*) > 1 THEN 'many' ELSE 'one' END AS label FROM t GROUP BY k HAVING label = 'many'",
      ).toRecords(),
    ).toEqual([{ label: 'many' }, { label: 'many' }]);
    expect(run('SELECT count(*) AS n FROM t HAVING n > 2').toRecords()).toEqual([{ n: 5n }]);
  });
  it('groups computed expressions and composite bigint keys without string coercion', () => {
    expect(
      run(
        "SELECT CASE WHEN k = 1 THEN 'a' ELSE 'b' END AS bucket, count(*) AS n FROM t GROUP BY CASE WHEN k = 1 THEN 'a' ELSE 'b' END ORDER BY n DESC",
      ).toRecords(),
    ).toEqual([
      { bucket: 'b', n: 3n },
      { bucket: 'a', n: 2n },
    ]);
    expect(run('SELECT k, v, count(*) AS n FROM t GROUP BY k, v').numRows).toBe(5);
  });
  it('emits composite-key groups in first-appearance order', () => {
    const input = Table.fromArrays(
      { k: [2, 1, 2, null, 1, 2], g: ['b', 'a', 'a', 'a', 'a', 'b'], v: [1, 2, 3, 4, 5, 6] },
      { types: { k: int32(), v: int32() } },
    );
    expect(
      run('SELECT k, g, count(*) AS n, sum(v) AS s FROM t GROUP BY k, g', input).toRecords(),
    ).toEqual([
      { k: 2, g: 'b', n: 2n, s: 7n },
      { k: 1, g: 'a', n: 2n, s: 7n },
      { k: 2, g: 'a', n: 1n, s: 3n },
      { k: null, g: 'a', n: 1n, s: 4n },
    ]);
  });
  it('distinguishes a global empty group from no keyed groups', () => {
    const empty = data.slice(0, 0);
    expect(run('SELECT count(*) AS n, count(v) AS present FROM t', empty).toRecords()).toEqual([
      { n: 0n, present: 0n },
    ]);
    expect(run('SELECT k, count(*) AS n FROM t GROUP BY k', empty).toRecords()).toEqual([]);
    expect(run('SELECT count(*) AS n FROM t HAVING count(*) > 0', empty).toRecords()).toEqual([]);
  });
  it('groups Float64 keys with -0 apart from 0 and all NaN values together', () => {
    const floats = Table.fromArrays(
      { k: [0, -0, 1.5, NaN, 1.5, NaN, -0, null] },
      { types: { k: float64() } },
    );
    const rows = run('SELECT k, count(*) AS n FROM t GROUP BY k', floats).toRecords();
    expect(rows.map(({ k, n }) => [Object.is(k, -0) ? '-0' : k, n])).toEqual([
      [0, 1n],
      ['-0', 2n],
      [1.5, 2n],
      [NaN, 2n],
      [null, 1n],
    ]);
  });
  it('keeps Float32 grouping in ClickHouse because in-memory values are not rounded to 32 bits', () => {
    expect(
      plan(
        'SELECT k, count(*) AS n FROM t GROUP BY k',
        Table.fromArrays({ k: [0.5] }, { types: { k: float32() } }),
      ),
    ).toHaveProperty('remote');
  });
  it('counts distinct non-NULL values per group and separates -0 from 0', () => {
    const input = Table.fromArrays(
      {
        k: [1, 1, 1, 1, 2, 2, 3],
        s: ['a', 'b', 'a', null, 'a', 'a', null],
        f: [0, -0, 0, NaN, NaN, null, null],
      },
      { types: { k: int32(), f: float64() } },
    );
    expect(
      run(
        'SELECT k, count(DISTINCT s) AS strings, count(DISTINCT f) AS floats FROM t GROUP BY k',
        input,
      ).toRecords(),
    ).toEqual([
      { k: 1, strings: 2n, floats: 3n },
      { k: 2, strings: 1n, floats: 1n },
      { k: 3, strings: 0n, floats: 0n },
    ]);
    expect(run('SELECT count(DISTINCT v) AS n FROM t').toRecords()).toEqual([{ n: 3n }]);
    expect(run('SELECT count(DISTINCT v) AS n FROM t', data.slice(0, 0)).toRecords()).toEqual([
      { n: 0n },
    ]);
  });
  it.each([
    'SELECT v, count(*) AS n FROM t GROUP BY k',
    'SELECT k FROM t GROUP BY k HAVING v > 0',
    'SELECT k FROM t GROUP BY k ORDER BY v',
    'SELECT sum(DISTINCT v) AS n FROM t',
    'SELECT count(DISTINCT k, v) AS n FROM t',
    'SELECT count(count(v)) AS n FROM t',
    'SELECT k FROM t GROUP BY ROLLUP(k)',
    'SELECT k FROM t GROUP BY 1',
    'SELECT count(*) AS k, count(k) AS total FROM t',
    'SELECT count(*) AS k FROM t WHERE k > 0',
    'SELECT count(*) AS k FROM t GROUP BY k HAVING k > 0',
  ])('refuses unsupported or ambiguous grouping: %s', (sql) => {
    expect(plan(sql)).toHaveProperty('remote');
  });
});

describe('ANY and aggregate filters', () => {
  it('keeps the first non-null value, including zero and an empty string', () => {
    const input = Table.fromArrays(
      { k: [1, 1, 1, 2, 2], n: [null, 0, 5, null, null], text: [null, '', 'later', null, null] },
      { types: { k: int32(), n: int32() } },
    );
    expect(
      run('SELECT k, any(n) AS number, any(text) AS label FROM t GROUP BY k', input).toRecords(),
    ).toEqual([
      { k: 1, number: 0, label: '' },
      { k: 2, number: null, label: null },
    ]);
    expect(run('SELECT any(n) AS number FROM t', input.slice(0, 0)).toRecords()).toEqual([
      { number: null },
    ]);
    expect(
      run('SELECT k, any(n) AS number FROM t GROUP BY k', input.slice(0, 0)).toRecords(),
    ).toEqual([]);
  });

  it('applies different predicates to sibling aggregates and retains unmatched groups', () => {
    const input = Table.fromArrays(
      { k: [1, 1, 1, 2], v: [2, 4, null, 8], p: [1, 0, null, 0] },
      { types: { k: int32(), v: int32(), p: uint8() } },
    );
    expect(
      run(
        'SELECT k, count(*) AS total, count(*) FILTER (WHERE p) AS selected, count(v) FILTER (WHERE NOT p) AS other, sum(v) FILTER (WHERE p) AS s, max(v) FILTER (WHERE p) AS m, any(v) FILTER (WHERE p) AS a FROM t GROUP BY k',
        input,
      ).toRecords(),
    ).toEqual([
      { k: 1, total: 3n, selected: 1n, other: 1n, s: 2n, m: 2, a: 2 },
      { k: 2, total: 1n, selected: 0n, other: 1n, s: null, m: null, a: null },
    ]);
    expect(run('SELECT count(*) FILTER (WHERE p) AS n FROM t', input).toRecords()).toEqual([
      { n: 1n },
    ]);
    expect(
      run('SELECT count(*) FILTER (WHERE p) AS n FROM t', input.slice(0, 0)).toRecords(),
    ).toEqual([{ n: 0n }]);
  });

  it('shares equivalent filtered aggregates but keeps different predicates separate', () => {
    const planned = plan(
      'SELECT count(*) FILTER (WHERE k = 1) AS a, countIf(k = 2) AS b FROM t HAVING countIf(k = 1) > 0 ORDER BY countIf(k = 2)',
    );
    expect(
      isInMemoryPlan(planned) &&
        planned.in_memory.operations.find((op) => 'aggregate' in op)?.aggregate.aggregates.length,
    ).toBe(2);
  });

  it.each([
    'SELECT any(NULL) AS n FROM t',
    'SELECT count(*) FILTER (WHERE k) AS n FROM t',
    'SELECT any(DISTINCT v) AS n FROM t',
    'SELECT anyRespectNulls(v) AS n FROM t',
    'SELECT anyLast(v) AS n FROM t',
    'SELECT any(any(v)) AS n FROM t',
    'SELECT count(*) FILTER (WHERE missing > 0) AS n FROM t',
    'SELECT count(*) FILTER (WHERE count(*) > 0) AS n FROM t',
    'SELECT count(*) FILTER (WHERE unknown(k)) AS n FROM t',
    'SELECT sum(DISTINCT v) FILTER (WHERE k = 1) AS n FROM t',
    'SELECT count(*) FILTER (WHERE k > 0) OVER () AS n FROM t',
  ])('refuses unsupported aggregate semantics: %s', (sql) => {
    expect(plan(sql)).toHaveProperty('remote');
  });
});
