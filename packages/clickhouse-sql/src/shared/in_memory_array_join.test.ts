import { describe, expect, it } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import type { InMemoryValueType } from '@noemata/sql/plan/in_memory_type.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { isInMemoryPlan, type InMemorySchema } from '@noemata/sql/plan/query_plan.ts';
import { ClickHouseDialect, clickhouseDialect } from './dialect.ts';

const NULLABLE_STRING: InMemoryValueType = { value: { string: {} }, nullable: true };
const schema: InMemorySchema = {
  columns: new Set(['i', 's', 'hs']),
  unorderable: new Set(['hs']),
  scalar_types: new Map<string, InMemoryValueType>([
    ['i', { value: { integer: { bits: 32, signed: true } }, nullable: false }],
    ['s', { value: { string: {} }, nullable: false }],
    ['hs', { value: { list: { element: NULLABLE_STRING } }, nullable: true }],
  ]),
};
const schemas = new Map([['ext', schema]]);
const dialect = new ClickHouseDialect({ aggregate_functions_null_for_empty: 0 });

function plan(sql: string) {
  return planInMemoryQuery(dialect.parseOrThrow(q.uncached, sql), schemas, {}, dialect).plan;
}

/** The kinds of the root plan's operations, in order. */
function operationKinds(sql: string): string[] {
  const planned = plan(sql);
  if (!isInMemoryPlan(planned)) {
    throw new Error(planned.remote.reason);
  }
  return planned.in_memory.operations.map((operation) => Object.keys(operation)[0]!);
}

describe('arrayJoin in memory', () => {
  it.each([
    ['SELECT i, arrayJoin(hs) AS h FROM ext', ['array_join', 'compute', 'project']],
    // WHERE filters the source rows unless it reads the element.
    [
      'SELECT arrayJoin(hs) AS h FROM ext WHERE i > 1',
      ['filter', 'array_join', 'compute', 'project'],
    ],
    ["SELECT i FROM ext WHERE arrayJoin(hs) = 'a'", ['array_join', 'filter', 'project']],
    // A window runs over the source rows unless it reads the element.
    [
      'SELECT arrayJoin(hs) AS h, count() OVER (PARTITION BY i) AS n FROM ext',
      ['window', 'array_join', 'compute', 'project'],
    ],
    [
      'SELECT arrayJoin(hs) AS h, count() OVER (PARTITION BY arrayJoin(hs)) AS n FROM ext',
      ['array_join', 'window', 'compute', 'project'],
    ],
    [
      'SELECT arrayJoin(hs) AS h, count() AS n FROM ext WHERE i > 1 GROUP BY h',
      ['filter', 'array_join', 'aggregate', 'compute', 'project'],
    ],
    [
      'SELECT count() AS n, max(arrayJoin(hs)) AS m FROM ext',
      ['array_join', 'aggregate', 'compute', 'project'],
    ],
  ])('%s', (sql, kinds) => {
    expect(operationKinds(sql)).toEqual(kinds);
  });

  it('types the element as the list element type', () => {
    const planned = plan('SELECT arrayJoin(hs) AS h FROM ext');
    expect(
      isInMemoryPlan(planned) &&
        planned.in_memory.operations.flatMap((operation) =>
          'array_join' in operation ? [operation.array_join.type] : [],
        ),
    ).toEqual([NULLABLE_STRING]);
  });

  it('is recognized by the ClickHouse dialect only for one argument', () => {
    expect(isInMemoryPlan(plan('SELECT arrayJoin(hs, hs) AS h FROM ext'))).toBe(false);
    expect(isInMemoryPlan(plan('SELECT arrayjoin(hs) AS h FROM ext'))).toBe(false);
  });

  it.each([
    // Two arrays expand the rows by their product.
    ['SELECT arrayJoin(hs) AS a, arrayJoin(array(s)) AS b FROM ext', 'array_join_arrays'],
    ["SELECT i FROM ext WHERE arrayJoin(hs) = arrayJoin(array('a'))", 'array_join_arrays'],
    // ClickHouse makes a CASE with a NULL branch a `Variant` that can hold NULL.
    ['SELECT arrayJoin(CASE WHEN i = 1 THEN hs END) AS a FROM ext', 'array_join_array'],
    ["SELECT has(CASE WHEN i = 1 THEN hs END, 'a') AS a FROM ext", 'unsupported_function'],
    ['SELECT arrayJoin(arrayJoin(array(hs))) AS a FROM ext', 'unsupported_function'],
    ['SELECT arrayJoin(s) AS a FROM ext', 'array_join_array'],
    ['SELECT arrayJoin(array()) AS a FROM ext', 'array_join_array'],
    ['SELECT arrayJoin(array(i = 1)) AS a FROM ext', 'array_join_array'],
    // ClickHouse expands grouped rows for calls read only by HAVING, ORDER BY,
    // or a SELECT item over grouped rows.
    ['SELECT i, count() AS n FROM ext GROUP BY i HAVING arrayJoin(hs) = s', 'having_expression'],
    ['SELECT i FROM ext GROUP BY i ORDER BY arrayJoin(hs)', 'order_by_expression'],
    ['SELECT arrayJoin(hs) AS h, count() AS n FROM ext GROUP BY i', 'select_aggregate'],
    ['SELECT i FROM ext ORDER BY arrayJoin(hs)', 'order_by_expression'],
    ['SELECT arrayJoin(hs) FROM ext', 'unsupported_function'],
  ])('%s stays remote', (sql, keyword) => {
    const planned = plan(sql);
    expect('remote' in planned ? planned.remote.keyword : 'in_memory').toBe(keyword);
  });

  it('plans with the default ClickHouse dialect', () => {
    expect(
      isInMemoryPlan(
        planInMemoryQuery(
          clickhouseDialect.parseOrThrow(q.uncached, 'SELECT s, arrayJoin(hs) AS h FROM ext'),
          schemas,
          {},
          clickhouseDialect,
        ).plan,
      ),
    ).toBe(true);
  });
});
