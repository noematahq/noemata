import { describe, expect, it } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import type { InMemoryValueType } from '@noemata/sql/plan/in_memory_type.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { isInMemoryPlan, type InMemorySchema } from '@noemata/sql/plan/query_plan.ts';
import { clickhouseDialect } from './dialect.ts';

const schema: InMemorySchema = {
  columns: new Set(['i8', 'i64', 'u16', 'f32', 'f64', 'n', 'b', 's']),
  unorderable: new Set(),
  scalar_types: new Map<string, InMemoryValueType>([
    ['i8', { value: { integer: { bits: 8, signed: true } }, nullable: false }],
    ['i64', { value: { integer: { bits: 64, signed: true } }, nullable: false }],
    ['u16', { value: { integer: { bits: 16, signed: false } }, nullable: false }],
    ['f32', { value: { float: { bits: 32 } }, nullable: false }],
    ['f64', { value: { float: { bits: 64 } }, nullable: false }],
    ['n', { value: { integer: { bits: 32, signed: true } }, nullable: true }],
    ['b', { value: { boolean: {} }, nullable: false }],
    ['s', { value: { string: {} }, nullable: false }],
  ]),
};
const schemas = new Map([['ext', schema]]);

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

describe('abs in memory', () => {
  it.each([
    // A signed integer turns into the unsigned integer of the same width.
    ['abs(i8)', { integer: { bits: 8, signed: false } }, false],
    ['abs(i64)', { integer: { bits: 64, signed: false } }, false],
    ['abs(u16)', { integer: { bits: 16, signed: false } }, false],
    ['abs(f32)', { float: { bits: 32 } }, false],
    ['abs(f64)', { float: { bits: 64 } }, false],
    ['abs(n)', { integer: { bits: 32, signed: false } }, true],
  ] as const)('%s', (expression, value, nullable) => {
    expect(computedType(`SELECT ${expression} AS a FROM ext`)).toEqual({ value, nullable });
  });

  it.each(['abs(s)', 'abs(b)', 'abs(i8, i8)'])('%s stays remote', (expression) => {
    const { plan } = planInMemoryQuery(
      clickhouseDialect.parseOrThrow(q.uncached, `SELECT ${expression} AS a FROM ext`),
      schemas,
      {},
      clickhouseDialect,
    );
    expect(isInMemoryPlan(plan)).toBe(false);
  });
});
