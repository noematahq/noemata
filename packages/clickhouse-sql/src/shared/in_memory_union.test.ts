import { describe, expect, it } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import type { InMemoryValueType } from '@noemata/sql/plan/in_memory_type.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import {
  isInMemoryPlan,
  type InMemoryQuerySource,
  type InMemorySchema,
} from '@noemata/sql/plan/query_plan.ts';
import { clickhouseDialect } from './dialect.ts';

const INT32: InMemoryValueType = {
  value: { integer: { bits: 32, signed: true } },
  nullable: false,
};
const STRING: InMemoryValueType = { value: { string: {} }, nullable: false };
const schema = (types: Record<string, InMemoryValueType>): InMemorySchema => ({
  columns: new Set(Object.keys(types)),
  unorderable: new Set(),
  scalar_types: new Map(Object.entries(types)),
});
const schemas = new Map([
  ['a', schema({ i: INT32, s: STRING, ns: { ...STRING, nullable: true } })],
  ['b', schema({ j: INT32, t: STRING, u: { value: { float: { bits: 64 } }, nullable: false } })],
]);

function plan(sql: string) {
  return planInMemoryQuery(
    clickhouseDialect.parseOrThrow(q.uncached, sql),
    schemas,
    {},
    clickhouseDialect,
  ).plan;
}

/** The union source a planned statement reads, at any depth of subqueries. */
function union(sql: string): Extract<InMemoryQuerySource<number>, { union_all: unknown }> {
  const planned = plan(sql);
  if (!isInMemoryPlan(planned)) {
    throw new Error(planned.remote.reason);
  }
  let source = planned.in_memory.source;
  while ('subquery' in source) {
    source = source.subquery.plan.source;
  }
  if (!('union_all' in source)) {
    throw new Error('expected a union_all source');
  }
  return source;
}

const columns = (sql: string) =>
  union(sql).union_all.columns.map(({ output, type }) => ({ output, type }));

describe('UNION ALL in memory', () => {
  it('names the columns after the first arm and reads the arms by position', () => {
    expect(columns('SELECT i, s FROM a UNION ALL SELECT j AS x, t FROM b')).toEqual([
      { output: 'i', type: INT32 },
      { output: 's', type: STRING },
    ]);
  });

  it('makes a column nullable when an arm is nullable', () => {
    expect(columns('SELECT s FROM a UNION ALL SELECT ns FROM a')).toEqual([
      { output: 's', type: { ...STRING, nullable: true } },
    ]);
  });

  it('plans a chain of arms and a union in FROM', () => {
    expect(
      union('SELECT i FROM a UNION ALL SELECT j FROM b UNION ALL SELECT i FROM a').union_all.arms,
    ).toHaveLength(2);
    expect(
      isInMemoryPlan(
        plan(
          'SELECT x, count() AS n FROM (SELECT i AS x FROM a UNION ALL SELECT j FROM b) GROUP BY x ORDER BY x',
        ),
      ),
    ).toBe(true);
  });

  it.each([
    ['SELECT i FROM a UNION DISTINCT SELECT j FROM b', 'set_operation'],
    ['SELECT i FROM a EXCEPT SELECT j FROM b', 'set_operation'],
    ['SELECT i, s FROM a UNION ALL SELECT j FROM b', 'union_column_count'],
    // ClickHouse widens these to a supertype, which the executor does not write.
    ['SELECT i FROM a UNION ALL SELECT u FROM b', 'union_column_types'],
    ['SELECT i FROM a UNION ALL SELECT abs(j) AS k FROM b', 'union_column_types'],
    ['SELECT s FROM a UNION ALL SELECT j FROM b', 'union_column_types'],
    ['SELECT i = 1 AS f FROM a UNION ALL SELECT j FROM b', 'union_column_types'],
    // ClickHouse reads the first select's WITH in every arm.
    [
      "WITH 'shared' AS v SELECT v AS out FROM a UNION ALL SELECT t AS out FROM b",
      'set_operation_with',
    ],
  ])('%s stays remote', (sql, keyword) => {
    const planned = plan(sql);
    expect('remote' in planned && planned.remote.keyword).toBe(keyword);
  });
});
