import { expect, it } from 'vitest';
import { inlinedInMemoryFragments } from '../../testing/inline_in_memory_fragments.ts';
import { rowSelectPlan } from '../../testing/row_select_plan.ts';
import type { InMemoryFragmentProgram } from '../in_memory_fragment_program.ts';
import { SEARCHED_CASE, SIMPLE_CASE } from '../in_memory_operations.ts';
import { InMemoryTableColumns } from '../in_memory_table_columns.ts';
import { integerValueType, literalValueType, scalarValueType } from '../in_memory_type.ts';
import type { InMemoryOp } from '../in_memory_type_rules.ts';
import { PlanCodeBuilder } from '../plan_code.ts';
import { perExecutionFragmentUse } from '../plan_fragments.ts';
import { typeInMemoryPlan } from '../type_in_memory_plan.ts';
import { COLUMN_READS, type PlanExpr } from '../untyped_plan.ts';
import { STANDARD_IN_MEMORY_RULES } from './standard_rules.ts';

/** A table `t` with the nullable string column `a` and the Float64 column `x`. */
const SCHEMAS: ReadonlyMap<string, InMemoryTableColumns> = new Map([
  [
    't',
    new InMemoryTableColumns({
      columns: new Set(['a', 'x']),
      unorderable: new Set<string>(),
      scalar_types: new Map([
        ['a', scalarValueType('string', true)],
        ['x', { value: { float: { bits: 64 as const } }, nullable: false }],
      ]),
    }),
  ],
]);

/**
 * The standard typing of `SELECT <op over operands> AS result FROM t`, with
 * fragments inlined, or the keyword of its refusal.
 */
function typed(op: InMemoryOp, operands: (code: PlanCodeBuilder) => PlanExpr[]): unknown {
  const code = new PlanCodeBuilder();
  const fragments: InMemoryFragmentProgram[] = [];
  const expression = perExecutionFragmentUse(
    { apply: { op, arguments: operands(code) } },
    { code, fragments },
  )!;
  const plan = rowSelectPlan({
    table: 't',
    code: code.finish(),
    fragments,
    where: null,
    items: [{ computed: { output: 'result', expression, windows: [], kind: 'case', call: null } }],
  });
  const result = typeInMemoryPlan(plan, SCHEMAS, STANDARD_IN_MEMORY_RULES, []);
  return 'plan' in result ? inlinedInMemoryFragments(result.plan) : result.remote.keyword;
}

const number = (code: PlanCodeBuilder, value: number, id: number): PlanExpr =>
  code.constant(value, integerValueType(64, true), id);

it('keeps standard CASE null matching and boolean-condition requirements', () => {
  expect({
    simple: typed(SIMPLE_CASE, (code) => [
      code.name('a', COLUMN_READS),
      code.constant(null, literalValueType(null), 0),
      number(code, 1, 1),
      number(code, 0, 2),
    ]),
    numericCondition: typed(SEARCHED_CASE, (code) => [
      number(code, 1, 0),
      number(code, 1, 1),
      number(code, 0, 2),
    ]),
  }).toMatchObject({
    simple: {
      operations: [
        { compute: { columns: [{ expression: { case: { nulls_equal: false } } }] } },
        { project: {} },
      ],
    },
    numericCondition: 'projection_item',
  });
});

it('widens mixed Int64 and Float64 CASE branches to Float64', () => {
  expect(
    typed(SEARCHED_CASE, (code) => [
      code.constant(true, literalValueType(true), 0),
      number(code, 1, 1),
      code.name('x', COLUMN_READS),
    ]),
  ).toMatchObject({
    operations: [
      { compute: { columns: [{ type: { value: { float: { bits: 64 } } } }] } },
      { project: {} },
    ],
  });
});
