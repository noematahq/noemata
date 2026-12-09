import { describe, expect, it } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import type { InMemoryValueType } from '@noemata/sql/plan/in_memory_type.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { inlinedInMemoryFragments } from '@noemata/sql/testing/inline_in_memory_fragments.ts';
import { isInMemoryPlan, type InMemorySchema } from '@noemata/sql/plan/query_plan.ts';
import { clickhouseDialect } from './dialect.ts';

const schema: InMemorySchema = {
  columns: new Set(['s', 'n', 'i']),
  unorderable: new Set(),
  scalar_types: new Map<string, InMemoryValueType>([
    ['s', { value: { string: {} }, nullable: false }],
    ['n', { value: { string: {} }, nullable: true }],
    ['i', { value: { integer: { bits: 64, signed: true } }, nullable: false }],
  ]),
};

function plan(sql: string) {
  return inlinedInMemoryFragments(
    planInMemoryQuery(
      clickhouseDialect.parseOrThrow(q.uncached, sql),
      new Map([['ext', schema]]),
      {},
      clickhouseDialect,
    ).plan,
  );
}

function computed(sql: string) {
  const planned = plan(sql);
  if (!isInMemoryPlan(planned)) {
    throw new Error(planned.remote.reason);
  }
  const compute = planned.in_memory.operations.find((operation) => 'compute' in operation);
  if (compute === undefined || !('compute' in compute)) {
    throw new Error('expected a compute operation');
  }
  return compute.compute.columns[0]!;
}

describe('replaceAll in memory', () => {
  it('plans string operands and propagates operand nullability', () => {
    expect(computed("SELECT replaceAll(s, '/', '-') AS a FROM ext")).toMatchObject({
      type: { value: { string: {} }, nullable: false },
      expression: { replace_all: {} },
    });
    expect(computed("SELECT replaceAll(s, n, '-') AS a FROM ext").type.nullable).toBe(true);
  });

  it.each(["replaceAll(i, '1', '2')", "replaceAll(s, '/')"])('%s stays remote', (expression) => {
    expect(isInMemoryPlan(plan(`SELECT ${expression} AS a FROM ext`))).toBe(false);
  });
});
