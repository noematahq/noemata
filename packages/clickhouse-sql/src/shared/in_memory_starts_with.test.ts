import { describe, expect, it } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import type { InMemoryValueType } from '@noemata/sql/plan/in_memory_type.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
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
  return planInMemoryQuery(
    clickhouseDialect.parseOrThrow(q.uncached, sql),
    new Map([['ext', schema]]),
    {},
    clickhouseDialect,
  ).plan;
}

/** The remote reason of `sql`, or `null` when it plans in memory. */
function remoteReason(sql: string): string | null {
  const planned = plan(sql);
  return isInMemoryPlan(planned) ? null : planned.remote.reason;
}

describe('startsWith in memory', () => {
  it('projects UInt8 and propagates operand nullability', () => {
    const planned = plan("SELECT startsWith(s, 'a') AS a, startsWith(n, s) AS b FROM ext");
    if (!isInMemoryPlan(planned)) {
      throw new Error(planned.remote.reason);
    }
    const types = planned.in_memory.operations.flatMap((operation) =>
      'compute' in operation ? operation.compute.columns.map((column) => column.type) : [],
    );
    expect(types).toEqual([
      { value: { integer: { bits: 8, signed: false } }, nullable: false },
      { value: { integer: { bits: 8, signed: false } }, nullable: true },
    ]);
  });

  it('plans a two-argument concat, which the parser reads as `||`', () => {
    expect({
      strings: remoteReason("SELECT * FROM ext WHERE s = concat(s, '/')"),
      integer: remoteReason("SELECT * FROM ext WHERE s = concat(i, '/')"),
    }).toEqual({ strings: null, integer: expect.any(String) });
  });

  it.each(["startsWith(i, '1')", 'startsWith(s)'])('%s stays remote', (expression) => {
    expect(remoteReason(`SELECT ${expression} AS a FROM ext`)).not.toBeNull();
  });
});
