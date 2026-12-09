import { describe, expect, it } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import type { InMemoryValueType } from '@noemata/sql/plan/in_memory_type.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { isInMemoryPlan, type InMemorySchema } from '@noemata/sql/plan/query_plan.ts';
import { clickhouseDialect } from './dialect.ts';

const schema: InMemorySchema = {
  columns: new Set(['i', 'big', 'f', 'f32', 'b', 's', 't', 'n']),
  unorderable: new Set(),
  scalar_types: new Map<string, InMemoryValueType>([
    ['i', { value: { integer: { bits: 32, signed: true } }, nullable: false }],
    ['big', { value: { integer: { bits: 64, signed: false } }, nullable: false }],
    ['f', { value: { float: { bits: 64 } }, nullable: false }],
    ['f32', { value: { float: { bits: 32 } }, nullable: false }],
    ['b', { value: { boolean: {} }, nullable: false }],
    ['s', { value: { string: {} }, nullable: false }],
    ['t', { value: { temporal: { unit: 'millisecond' } }, nullable: false }],
    ['n', { value: { float: { bits: 64 } }, nullable: true }],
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

describe('toString / CAST(x AS String) in memory', () => {
  it.each([
    'SELECT toString(i) AS s FROM ext',
    'SELECT CAST(big AS String) AS s FROM ext',
    'SELECT toString(f) AS s FROM ext',
    'SELECT toString(b) AS s FROM ext',
    'SELECT toString(i / 2) AS s FROM ext',
    'SELECT toString(n) AS s FROM ext',
  ])('plans %s', (sql) => {
    expect(isInMemoryPlan(plan(sql))).toBe(true);
  });

  it('keeps a string operand as it is', () => {
    const planned = plan('SELECT toString(s) AS s2 FROM ext');
    expect(isInMemoryPlan(planned)).toBe(true);
    expect(JSON.stringify(isInMemoryPlan(planned) && planned.in_memory)).not.toContain('to_string');
  });

  it('toString carries the operand nullability', () => {
    const planned = plan('SELECT toString(n) AS s FROM ext');
    if (!isInMemoryPlan(planned)) {
      throw new Error(planned.remote.reason);
    }
    const compute = planned.in_memory.operations.find((operation) => 'compute' in operation);
    expect(compute).toMatchObject({
      compute: { columns: [{ type: { value: { string: {} }, nullable: true } }] },
    });
  });

  it.each([
    // `CAST(nullable AS String)` fails on a NULL cell where `toString` returns NULL.
    'SELECT CAST(n AS String) AS s FROM ext',
    // A Float32 prints its own shortest digits, which a double cannot reproduce.
    'SELECT toString(f32) AS s FROM ext',
    // A temporal prints as a date, which the executor does not format.
    'SELECT toString(t) AS s FROM ext',
  ])('refuses %s', (sql) => {
    expect(isInMemoryPlan(plan(sql))).toBe(false);
  });
});
