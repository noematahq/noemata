import { describe, expect, it } from 'vitest';
import type { InMemoryValueType } from '@noemata/sql/plan/in_memory_type.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { isInMemoryPlan, type InMemorySchema } from '@noemata/sql/plan/query_plan.ts';
import { q, type QueryNode } from '@noemata/sql/query_node.ts';
import { clickhouseDialect } from './dialect.ts';

const schema: InMemorySchema = {
  columns: new Set(['i', 'b', 'm', 'nb']),
  unorderable: new Set(),
  scalar_types: new Map<string, InMemoryValueType>([
    ['i', { value: { integer: { bits: 32, signed: true } }, nullable: false }],
    ['b', { value: { boolean: {} }, nullable: false }],
    ['m', { value: { integer: { bits: 32, signed: true } }, nullable: true }],
    ['nb', { value: { boolean: {} }, nullable: true }],
  ]),
};
const schemas = new Map([['ext', schema]]);

/** Whether the projection materializes as `UInt8` (a cast) or as `Bool`. */
function projectsAs(expression: string): 'UInt8' | 'Bool' {
  return typeOfComputed(
    clickhouseDialect.parseOrThrow(q.uncached, `SELECT ${expression} AS r FROM ext`),
  );
}

/** Whether the first computed column of `root` materializes as `UInt8` or as `Bool`. */
function typeOfComputed(root: QueryNode): 'UInt8' | 'Bool' {
  const { plan } = planInMemoryQuery(root, schemas, {}, clickhouseDialect);
  if (!isInMemoryPlan(plan)) {
    throw new Error(plan.remote.reason);
  }
  const compute = plan.in_memory.operations.find((operation) => 'compute' in operation);
  if (compute === undefined || !('compute' in compute)) {
    throw new Error('expected a compute operation');
  }
  return 'integer' in compute.compute.columns[0]!.type.value ? 'UInt8' : 'Bool';
}

describe('a boolean projection is UInt8 unless ClickHouse types it Bool', () => {
  it.each([
    // The values `toTypeName` reports on ClickHouse.
    ['i = 1', 'UInt8'],
    ['i = 1 AND i < 3', 'UInt8'],
    ['NOT (i = 1)', 'UInt8'],
    ['NOT i', 'UInt8'],
    ['i IS NULL', 'UInt8'],
    ['CASE WHEN b THEN i = 1 ELSE i = 2 END', 'UInt8'],
    ['CASE WHEN i = 1 THEN i = 2 ELSE true END', 'UInt8'],
    ['coalesce(m = 1, m = 2)', 'UInt8'],
    ['coalesce(m = 1, b)', 'UInt8'],
    ['true', 'Bool'],
    ['NOT b', 'Bool'],
    ['b AND i = 1', 'Bool'],
    ['i = 1 OR b', 'Bool'],
    ['CASE WHEN i = 1 THEN true ELSE i = 2 END', 'Bool'],
    ['coalesce(nb, m = 1)', 'Bool'],
  ] as const)('%s → %s', (expression, expected) => {
    expect(projectsAs(expression)).toBe(expected);
  });

  // `NOT {cond}` keeps one fragment whose argument is the bound expression's
  // own fragment use; the projection reads the bound expression's structure.
  const negated = q.template('statement', { cond: 'expression' }, ({ cond }, tq) =>
    tq.select({
      items: [
        tq.aliasedSelectItem(
          tq.selectItem(tq.unary({ not: {} }, cond)),
          tq.unqualifiedIdentifier('r'),
        ),
      ],
      from: tq.ident('ext'),
    }),
  );
  it.each([
    ['i = 1', 'UInt8'],
    ['b', 'Bool'],
    ['b AND i = 1', 'Bool'],
  ] as const)('NOT {cond} with cond = %s → %s', (cond, expected) => {
    const root = negated.bind({ cond: clickhouseDialect.parseExpressionOrThrow(q.uncached, cond) });
    expect(typeOfComputed(root)).toBe(expected);
  });
});
