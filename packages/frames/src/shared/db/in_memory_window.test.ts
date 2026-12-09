import { describe, expect, it } from 'vitest';
import { float64, int32, utf8 } from '@uwdata/flechette';
import { q } from '@noemata/sql/query_node.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { isInMemoryPlan } from '@noemata/sql/plan/query_plan.ts';
import { Table } from '@noemata/table/table.ts';
import { inMemorySchemas } from './in_memory_schema.ts';
import { executeInMemoryPlan } from './execute_in_memory_plan.ts';

const data = Table.fromArrays(
  { g: [1, 1, 1, 2, 2, 1], v: [3, 1, 3, 5, null, null] },
  { types: { g: int32(), v: float64() } },
);

const tables = new Map([['t', data]]);

function run(sql: string, inputs = tables) {
  const { plan: planned, parameters } = planInMemoryQuery(
    testDialect.parseOrThrow(q.uncached, sql),
    inMemorySchemas(inputs),
    {},
    testDialect,
  );
  if (!isInMemoryPlan(planned)) {
    throw new Error(planned.remote.reason);
  }
  return executeInMemoryPlan(structuredClone(planned.in_memory), inputs, {
    parameters,
    program: null,
  });
}

describe('aggregate windows', () => {
  it('covers the whole partition without ORDER BY', () => {
    expect(
      run('SELECT v, count(v) OVER (PARTITION BY g) AS n, sum(v) OVER () AS total FROM t')
        .toRecords()
        .map(({ n, total }) => [n, total]),
    ).toEqual([
      [3n, 12],
      [3n, 12],
      [3n, 12],
      [1n, 12],
      [1n, 12],
      [3n, 12],
    ]);
  });

  it('runs up to the current row with ORDER BY, and peers share the value at the end of their group', () => {
    expect(
      run(
        'SELECT v, count(v) OVER (ORDER BY v) AS n, count(*) OVER (PARTITION BY g ORDER BY v) AS rows, sum(v) OVER (ORDER BY v) AS total FROM t',
      )
        .toRecords()
        .map(({ v, n, rows, total }) => [v, n, rows, total]),
    ).toEqual([
      [3, 3n, 3n, 7],
      [1, 1n, 1n, 1],
      [3, 3n, 3n, 7],
      [5, 4n, 1n, 12],
      [null, 4n, 2n, 12],
      [null, 4n, 4n, 12],
    ]);
  });
});

describe('window partitions and order', () => {
  const keyed = new Map([
    [
      't',
      Table.fromArrays(
        {
          g: [NaN, -0, 0, NaN, 1, 1, null],
          h: ['b', 'a', 'a', 'b', '', '𐀀', null],
          v: [2, 1, 1, 2, 3, 3, 4],
        },
        { types: { g: float64(), h: utf8(), v: int32() } },
      ),
    ],
  ]);
  it('partitions NaN together and -0 with 0, and orders ties by row', () => {
    expect(
      run(
        'SELECT row_number() OVER (PARTITION BY g ORDER BY v DESC) AS r, row_number() OVER (PARTITION BY g, h ORDER BY v) AS r2, row_number() OVER (ORDER BY h DESC) AS r3, count(*) OVER (PARTITION BY g ORDER BY h) AS c FROM t',
        keyed,
      )
        .toRecords()
        .map(({ r, r2, r3, c }) => [r, r2, r3, c]),
    ).toEqual([
      [1n, 1n, 4n, 2n],
      [1n, 1n, 6n, 2n],
      [2n, 2n, 7n, 2n],
      [2n, 2n, 5n, 2n],
      [1n, 1n, 3n, 1n],
      [2n, 1n, 2n, 2n],
      [1n, 1n, 1n, 1n],
    ]);
  });
});
