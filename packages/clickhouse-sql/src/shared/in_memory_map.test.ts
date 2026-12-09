import { describe, expect, it } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import { stringMapValueType, type InMemoryValueType } from '@noemata/sql/plan/in_memory_type.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { isInMemoryPlan, type InMemorySchema } from '@noemata/sql/plan/query_plan.ts';
import { clickhouseDialect } from './dialect.ts';

const STRING: InMemoryValueType = { value: { string: {} }, nullable: false };
const NULLABLE_STRING: InMemoryValueType = { value: { string: {} }, nullable: true };
const schema: InMemorySchema = {
  columns: new Set(['i', 's', 'ns', 'ks', 'vs', 'nks', 'attributes']),
  unorderable: new Set(['ks', 'vs', 'nks', 'attributes']),
  scalar_types: new Map<string, InMemoryValueType>([
    ['i', { value: { integer: { bits: 32, signed: true } }, nullable: false }],
    ['s', STRING],
    ['ns', NULLABLE_STRING],
    ['ks', { value: { list: { element: STRING } }, nullable: false }],
    ['vs', { value: { list: { element: NULLABLE_STRING } }, nullable: false }],
    ['nks', { value: { list: { element: NULLABLE_STRING } }, nullable: false }],
    ['attributes', stringMapValueType(false)],
  ]),
};
const schemas = new Map([['ext', schema]]);

function plan(sql: string) {
  return planInMemoryQuery(
    clickhouseDialect.parseOrThrow(q.uncached, sql),
    schemas,
    {},
    clickhouseDialect,
  ).plan;
}

function computedType(sql: string): InMemoryValueType {
  const planned = plan(sql);
  if (!isInMemoryPlan(planned)) {
    throw new Error(planned.remote.reason);
  }
  const compute = planned.in_memory.operations.find((operation) => 'compute' in operation);
  if (compute === undefined || !('compute' in compute)) {
    throw new Error('expected a compute operation');
  }
  return compute.compute.columns[0]!.type;
}

describe('maps in memory', () => {
  it.each([
    ["map('a', s)", stringMapValueType(false)],
    ["map('a', s, 'a', 'x')", stringMapValueType(false)],
    ["map('a', ns)", stringMapValueType(true)],
    ["map('a', s, 'b', NULL)", stringMapValueType(true)],
    ['mapFromArrays(ks, ks)', stringMapValueType(false)],
    ['mapFromArrays(ks, vs)', stringMapValueType(true)],
    ["mapFromArrays(array('a', 'b'), array(s, ns))", stringMapValueType(true)],
    ["map('a', s)['a']", STRING],
    ["map('a', ns)['b']", NULLABLE_STRING],
    ["attributes['service.name']", STRING],
    ['attributes[s]', STRING],
    ["arrayElement(attributes, 'k')", STRING],
    ["if(i = 1, attributes, map('a', s))", stringMapValueType(false)],
    ["coalesce(attributes, map('a', s))", stringMapValueType(false)],
    ["CASE attributes['k'] WHEN 'v' THEN s ELSE '' END", STRING],
  ] as const)('%s', (expression, type) => {
    expect(computedType(`SELECT ${expression} AS a FROM ext`)).toEqual(type);
  });

  it('keeps a map column through a projection', () => {
    const planned = plan('SELECT attributes FROM ext');
    expect(isInMemoryPlan(planned)).toBe(true);
  });

  it.each([
    // ClickHouse types these with keys or values the executor does not hold.
    'SELECT map() AS a FROM ext',
    "SELECT map('a', 1) AS a FROM ext",
    "SELECT map(1, 'a') AS a FROM ext",
    "SELECT map('a', NULL) AS a FROM ext",
    // A nullable key is an error in ClickHouse.
    "SELECT map(ns, 'a') AS a FROM ext",
    // An odd argument count is an error in ClickHouse.
    "SELECT map('a', s, 'b') AS a FROM ext",
    // ClickHouse accepts nullable key elements and strips their nullability.
    'SELECT mapFromArrays(nks, ks) AS a FROM ext',
    'SELECT mapFromArrays(array(), array()) AS a FROM ext',
    "SELECT mapFromArrays(ks, array('a'), ks) AS a FROM ext",
    // A bracket array literal has no IR shape, so the call stays text.
    "SELECT mapFromArrays(['a'], ['x']) AS a FROM ext",
    // A nullable subscript types as `Nullable(String)` in ClickHouse.
    'SELECT attributes[ns] AS a FROM ext',
    'SELECT attributes[NULL] AS a FROM ext',
    'SELECT attributes[i] AS a FROM ext',
    'SELECT ks[1] AS a FROM ext',
    'SELECT attributes = attributes AS a FROM ext',
    "SELECT if(i = 1, attributes, map('a', ns)) AS a FROM ext",
    // The executor compares a simple CASE operand with a `when` value by
    // identity, and ClickHouse compares maps by their entries.
    "SELECT CASE attributes WHEN map('a', s) THEN 1 ELSE 0 END AS a FROM ext",
    "SELECT CASE map('a', s) WHEN attributes THEN 1 ELSE 0 END AS a FROM ext",
    'SELECT CASE NULL WHEN attributes THEN 1 ELSE 0 END AS a FROM ext',
    "SELECT caseWithExpression(attributes, map('a', s), 1, 0) AS a FROM ext",
    'SELECT any(attributes) AS a FROM ext',
    'SELECT count(DISTINCT attributes) AS a FROM ext',
    'SELECT attributes, count() AS n FROM ext GROUP BY attributes',
    'SELECT i FROM ext ORDER BY attributes',
    "SELECT map('a', s) AS m FROM ext ORDER BY m",
    'SELECT count() OVER (PARTITION BY attributes) AS a FROM ext',
  ])('%s stays remote', (sql) => {
    expect(isInMemoryPlan(plan(sql))).toBe(false);
  });

  it.each([
    "SELECT map('a', s) AS m FROM ext ORDER BY m",
    // The sort of a grouped select orders a map by its string form.
    "SELECT i FROM ext GROUP BY i ORDER BY map(if(i = 1, 'a', 'a!'), 'v') LIMIT 1",
    "SELECT i, map('a', toString(count())) AS m FROM ext GROUP BY i ORDER BY m",
    "SELECT count() AS n FROM ext ORDER BY map('a', 'b')",
    "SELECT i FROM (SELECT i FROM ext GROUP BY i ORDER BY map('a', toString(i)) LIMIT 1)",
    "SELECT i FROM ext UNION ALL SELECT i FROM (SELECT i FROM ext GROUP BY i ORDER BY map('a', toString(i)) LIMIT 1)",
    // A subquery's or a UNION ALL's computed map column.
    "SELECT m FROM (SELECT map('a', s) AS m FROM ext) ORDER BY m",
    "SELECT m FROM (SELECT map('b', s) AS m FROM ext UNION ALL SELECT map('a', s) AS m FROM ext) ORDER BY m",
  ])('names the refusal of ORDER BY a map in %s', (sql) => {
    expect(plan(sql)).toEqual({
      remote: {
        keyword: 'order_by_type',
        reason: 'ORDER BY a map column is not supported in memory',
        refusals: [],
      },
    });
  });

  it('orders a grouped select by a map entry', () => {
    expect(
      isInMemoryPlan(
        plan("SELECT i FROM ext GROUP BY i ORDER BY map('a', toString(i))['a'] LIMIT 1"),
      ),
    ).toBe(true);
  });
});
