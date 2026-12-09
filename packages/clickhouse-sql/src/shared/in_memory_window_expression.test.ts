import { describe, expect, it } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import type { InMemoryValueType } from '@noemata/sql/plan/in_memory_type.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { isInMemoryPlan, type InMemorySchema } from '@noemata/sql/plan/query_plan.ts';
import { clickhouseDialect } from './dialect.ts';

const schema: InMemorySchema = {
  columns: new Set(['i', 's', 'n']),
  unorderable: new Set(),
  scalar_types: new Map<string, InMemoryValueType>([
    ['i', { value: { integer: { bits: 32, signed: true } }, nullable: false }],
    ['s', { value: { string: {} }, nullable: false }],
    ['n', { value: { float: { bits: 64 } }, nullable: true }],
  ]),
};
const schemas = new Map([['ext', schema]]);
const UINT64: InMemoryValueType = {
  value: { integer: { bits: 64, signed: false } },
  nullable: false,
};

function plan(sql: string) {
  return planInMemoryQuery(
    clickhouseDialect.parseOrThrow(q.uncached, sql),
    schemas,
    {},
    clickhouseDialect,
  ).plan;
}

function operations(sql: string) {
  const planned = plan(sql);
  if (!isInMemoryPlan(planned)) {
    throw new Error(planned.remote.reason);
  }
  return planned.in_memory.operations;
}

describe('a window function inside an expression', () => {
  it('lifts the window into a hidden column the expression reads', () => {
    const ops = operations('SELECT i, row_number() OVER (ORDER BY i) <= 2 AS head FROM ext');
    expect(ops.map((operation) => Object.keys(operation)[0])).toEqual([
      'window',
      'compute',
      'project',
    ]);
    expect(ops[0]).toEqual({
      window: {
        strings: 'utf8',
        columns: [
          {
            output: '__window_1_0',
            value: { row_number: {} },
            partition_by: [],
            order_by: [{ expression: { column: { ref: 0 } }, desc: false }],
            type: UINT64,
          },
        ],
      },
    });
    // The hidden column follows the one source column the plan reads.
    expect(JSON.stringify(ops[1])).toContain('{"column":{"ref":1}}');
    expect(ops[2]).toEqual({
      project: {
        columns: [
          { source: 0, output: 'i' },
          { source: 2, output: 'head' },
        ],
      },
    });
  });

  it('runs every window, projected or lifted, in one operation ahead of the compute', () => {
    const ops = operations(
      'SELECT i + 1 AS next, count() OVER (PARTITION BY s) AS per_s, sum(i) OVER () - sum(n) OVER () AS diff FROM ext',
    );
    expect(ops.map((operation) => Object.keys(operation)[0])).toEqual([
      'window',
      'compute',
      'project',
    ]);
    const window = ops[0]!;
    if (!('window' in window)) {
      throw new Error('expected a window operation');
    }
    expect(window.window.columns.map(({ output, type }) => [output, type])).toEqual([
      ['__window_1', UINT64],
      ['__window_2_0', { value: { integer: { bits: 64, signed: true } }, nullable: false }],
      ['__window_2_1', { value: { float: { bits: 64 } }, nullable: true }],
    ]);
  });

  it.each([
    [
      'SELECT avg(i) OVER () > 1 AS above FROM ext',
      'window_function',
      'the window function is not supported in memory',
    ],
    [
      'SELECT row_number() OVER () <= 2 AS head FROM ext',
      'row_number_order',
      'row_number() requires an ORDER BY in the window',
    ],
    [
      'SELECT row_number() OVER (ORDER BY sum(i) OVER ()) <= 2 AS head FROM ext',
      'window_order_expression',
      'an ORDER BY expression is not supported in memory',
    ],
    [
      'SELECT row_number() OVER (ORDER BY i) <= 2 FROM ext',
      'projection_item',
      'a binary projection item is not supported in memory',
    ],
  ])("%s refuses with the window planner's reason", (sql, keyword, reason) => {
    expect(plan(sql)).toEqual({ remote: { keyword, reason, refusals: [] } });
  });
});
