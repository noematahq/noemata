import { expect, it, vi } from 'vitest';
import { int32 } from '@uwdata/flechette';
import { q } from '@noemata/sql/query_node.ts';
import { equalInstructionFields } from '@noemata/sql/plan/in_memory_expression_identity.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import {
  isInMemoryPlan,
  type InMemoryExpression,
  type InMemoryQueryPlan,
} from '@noemata/sql/plan/query_plan.ts';
import { inlinedInMemoryFragments } from '@noemata/sql/testing/inline_in_memory_fragments.ts';
import { Table } from '@noemata/table/table.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { executeInMemoryPlan } from './execute_in_memory_plan.ts';
import { inMemorySchemas } from './in_memory_schema.ts';

const tables = new Map([
  ['t', Table.fromArrays({ v: [1, 2, 3, 4, 5] }, { types: { v: int32() } })],
]);

/**
 * A filter and a compute operation in a subquery, and an aggregate over it.
 * Each of the three operations reads the constant `2 + 3`. The fragments of
 * the plan are read in place, which gives the instruction trees an
 * executor shares subexpressions across.
 */
function plan(): InMemoryQueryPlan<number> {
  const { plan: planned } = planInMemoryQuery(
    testDialect.parseOrThrow(
      q.uncached,
      'SELECT g, sum(w * (2 + 3)) AS s FROM (SELECT v % 2 AS g, v * (2 + 3) AS w FROM t WHERE v * (2 + 3) > 5) GROUP BY g ORDER BY g',
    ),
    inMemorySchemas(tables),
    {},
    testDialect,
  );
  if (!isInMemoryPlan(planned)) {
    throw new Error(planned.remote.reason);
  }
  return inlinedInMemoryFragments(planned.in_memory);
}

/** Where a `2 + 3` expression sits in a plan, and the kind of its operation. */
interface ConstantSum {
  kind: string;
  holder: Record<string, unknown>;
  name: string;
}

function isConstantSum(value: object): boolean {
  if (!('add' in value)) {
    return false;
  }
  const { left, right } = (value as { add: { left: object; right: object } }).add;
  return 'literal' in left && 'literal' in right;
}

/** Each `2 + 3` expression in `planned`, innermost subquery first. */
function constantSums(planned: InMemoryQueryPlan<number>): ConstantSum[] {
  const found: ConstantSum[] = [];
  if ('subquery' in planned.source) {
    found.push(...constantSums(planned.source.subquery.plan));
  }
  for (const operation of planned.operations) {
    const kind = Object.keys(operation)[0]!;
    const visit = (value: object): void => {
      const holder = value as Record<string, unknown>;
      for (const [name, child] of Object.entries(holder)) {
        if (typeof child !== 'object' || child === null) {
          continue;
        }
        if (isConstantSum(child)) {
          found.push({ kind, holder, name });
        } else {
          visit(child);
        }
      }
    };
    visit(operation);
  }
  return found;
}

/** A copy of `planned` whose `2 + 3` expressions are the objects `replacement` returns. */
function withConstantSums(
  planned: InMemoryQueryPlan<number>,
  replacement: () => InMemoryExpression<number>,
): InMemoryQueryPlan<number> {
  const copy = structuredClone(planned);
  for (const { holder, name } of constantSums(copy)) {
    holder[name] = replacement();
  }
  return copy;
}

/** Counts `Array.isArray` calls; comparing two instructions makes one for each operand field. */
function isArrayCalls<T>(work: () => T): { result: T; calls: number } {
  const isArray = vi.spyOn(Array, 'isArray');
  try {
    const result = work();
    return { result, calls: isArray.mock.calls.length };
  } finally {
    isArray.mockRestore();
  }
}

it('interns an expression once across the scopes of one plan execution', () => {
  const planned = plan();
  const sums = constantSums(planned);
  const sum = sums[0]!.holder[sums[0]!.name] as InMemoryExpression<number>;
  const one = structuredClone(sum);
  const shared = isArrayCalls(() =>
    executeInMemoryPlan(
      withConstantSums(planned, () => one),
      tables,
      { parameters: [], program: null },
    ).toRecords(),
  );
  const separate = isArrayCalls(() =>
    executeInMemoryPlan(
      withConstantSums(planned, () => structuredClone(sum)),
      tables,
      { parameters: [], program: null },
    ).toRecords(),
  );
  const copy = structuredClone(sum);
  const interned = isArrayCalls(() => equalInstructionFields(sum, copy));
  expect({
    kinds: sums.map(({ kind }) => kind),
    rows: shared.result,
    separateRows: separate.result,
    extraCalls: separate.calls - shared.calls,
    internsExpression: interned.calls > 0,
  }).toEqual({
    kinds: ['filter', 'compute', 'aggregate'],
    rows: [
      { g: 0, s: 150n },
      { g: 1, s: 200n },
    ],
    separateRows: shared.result,
    extraCalls: (sums.length - 1) * interned.calls,
    internsExpression: true,
  });
});
