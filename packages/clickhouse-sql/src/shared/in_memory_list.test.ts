import { describe, expect, it } from 'vitest';
import type { InMemoryValueType } from '@noemata/sql/plan/in_memory_type.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { isInMemoryPlan, type InMemorySchema } from '@noemata/sql/plan/query_plan.ts';
import { q } from '@noemata/sql/query_node.ts';
import { aliasedSelectItem } from '@noemata/sql/structured_query.ts';
import { structuredQueryToNode } from '@noemata/sql/structured_query_to_node.ts';
import { clickhouseDialect } from './dialect.ts';

const FLOAT64: InMemoryValueType = { value: { float: { bits: 64 } }, nullable: false };
const NULLABLE_FLOAT64: InMemoryValueType = { value: { float: { bits: 64 } }, nullable: true };
const schema: InMemorySchema = {
  columns: new Set(['i', 's', 'h', 'hs', 'n']),
  unorderable: new Set(['h', 'hs']),
  scalar_types: new Map<string, InMemoryValueType>([
    ['i', { value: { integer: { bits: 32, signed: true } }, nullable: false }],
    ['s', { value: { string: {} }, nullable: false }],
    ['h', { value: { list: { element: NULLABLE_FLOAT64 } }, nullable: false }],
    [
      'hs',
      { value: { list: { element: { value: { string: {} }, nullable: true } } }, nullable: true },
    ],
    ['n', { value: { float: { bits: 64 } }, nullable: true }],
  ]),
};
const schemas = new Map([['ext', schema]]);
const UINT8: InMemoryValueType = {
  value: { integer: { bits: 8, signed: false } },
  nullable: false,
};

function computedType(sql: string): InMemoryValueType {
  const { plan } = planInMemoryQuery(
    clickhouseDialect.parseOrThrow(q.uncached, sql),
    schemas,
    {},
    clickhouseDialect,
  );
  if (!isInMemoryPlan(plan)) {
    throw new Error(plan.remote.reason);
  }
  const compute = plan.in_memory.operations.find((operation) => 'compute' in operation);
  if (compute === undefined || !('compute' in compute)) {
    throw new Error('expected a compute operation');
  }
  return compute.compute.columns[0]!.type;
}

const listOf = (element: InMemoryValueType, nullable = false): InMemoryValueType => ({
  value: { list: { element } },
  nullable,
});

describe('arrays in memory', () => {
  it.each([
    ['array()', listOf({ value: { null: {} }, nullable: true })],
    ['array(i, 1.5)', listOf(FLOAT64)],
    ['array(n)', listOf(NULLABLE_FLOAT64)],
    ['array(s, NULL)', listOf({ value: { string: {} }, nullable: true })],
    ['arrayConcat(h, array(i))', listOf(NULLABLE_FLOAT64)],
    [
      'arrayConcat(array(), array(i))',
      listOf({ value: { integer: { bits: 32, signed: true } }, nullable: false }),
    ],
    // ClickHouse reads a NULL list cell as an empty array, so the result is never NULL.
    ['arrayConcat(hs, array(s))', listOf({ value: { string: {} }, nullable: true })],
    ['arraySlice(h, -10)', listOf(NULLABLE_FLOAT64)],
    ['coalesce(hs, array())', listOf({ value: { string: {} }, nullable: true })],
    ['CASE WHEN i = 1 THEN h ELSE array() END', listOf(NULLABLE_FLOAT64)],
    // `has` is a non-null UInt8, also for a NULL value or a nullable list.
    ["has(hs, 'a')", UINT8],
    ['has(hs, NULL)', UINT8],
    ['has(h, i)', UINT8],
    ['has(array(), s)', UINT8],
  ] as const)('%s', (expression, type) => {
    expect(computedType(`SELECT ${expression} AS a FROM ext`)).toEqual(type);
  });

  it('plans the list macros through their ClickHouse expansions', () => {
    const node = structuredQueryToNode({
      from: q.uncached.ident('ext'),
      select: [
        aliasedSelectItem<never, ReturnType<typeof q.uncached.listSlice>>(
          'a',
          q.uncached.listSlice(
            q.uncached.listConcat([
              q.uncached.ident('h'),
              q.uncached.list([q.uncached.ident('i')]),
            ]),
            -10,
          ),
        ),
      ],
    });
    const { plan } = planInMemoryQuery(node, schemas, {}, clickhouseDialect);
    expect(isInMemoryPlan(plan)).toBe(true);
    expect(JSON.stringify(isInMemoryPlan(plan) && plan.in_memory)).toContain('"list_slice"');
  });

  it.each([
    'SELECT arrayConcat(h, i) AS a FROM ext',
    'SELECT arraySlice(h, i) AS a FROM ext',
    'SELECT arraySlice(h, NULL) AS a FROM ext',
    'SELECT arraySlice(h, 1, 2) AS a FROM ext',
    'SELECT array(h, i) AS a FROM ext',
    'SELECT arrayConcat(h, array(toUInt64(1))) AS a FROM ext',
    'SELECT h = h AS a FROM ext',
    'SELECT h < h AS a FROM ext',
    'SELECT max(h) AS a FROM ext',
    'SELECT sum(h) OVER () AS a FROM ext',
    'SELECT count() OVER (PARTITION BY h) AS a FROM ext',
    'SELECT h, count() AS n FROM ext GROUP BY h',
    'SELECT i FROM ext ORDER BY h',
    'SELECT toString(h) AS a FROM ext',
    // The executor compares a simple CASE operand with a `when` value by
    // identity, and ClickHouse compares arrays by their elements.
    'SELECT CASE h WHEN array(1.5) THEN 1 ELSE 0 END AS a FROM ext',
    'SELECT CASE array(s) WHEN hs THEN 1 ELSE 0 END AS a FROM ext',
    // The sort operation orders a list cell by its string form.
    'SELECT array(s) AS a FROM ext ORDER BY a',
    'SELECT i FROM ext GROUP BY i ORDER BY array(toString(i))',
    // `has` over a value of another category, a map or a scalar.
    'SELECT has(hs, i) AS a FROM ext',
    'SELECT has(h, s) AS a FROM ext',
    'SELECT has(s, s) AS a FROM ext',
    'SELECT has(h, h) AS a FROM ext',
  ])('%s stays remote', (sql) => {
    expect(
      isInMemoryPlan(
        planInMemoryQuery(
          clickhouseDialect.parseOrThrow(q.uncached, sql),
          schemas,
          {},
          clickhouseDialect,
        ).plan,
      ),
    ).toBe(false);
  });

  it('plans has with a placeholder value as an execution parameter', () => {
    const { plan, parameters } = planInMemoryQuery(
      clickhouseDialect.parseOrThrow(q.uncached, 'SELECT has(hs, {b:String}) AS a FROM ext'),
      schemas,
      { b: 'x' },
      clickhouseDialect,
    );
    expect({ in_memory: isInMemoryPlan(plan), parameters }).toEqual({
      in_memory: true,
      parameters: ['x'],
    });
  });
});
