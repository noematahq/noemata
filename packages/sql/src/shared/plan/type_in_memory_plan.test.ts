import { describe, expect, it } from 'vitest';
import { inlinedInMemoryFragments } from '../testing/inline_in_memory_fragments.ts';
import { rowSelectPlan } from '../testing/row_select_plan.ts';
import { InMemoryFragmentCode } from './in_memory_fragment_code.ts';
import type { InMemoryFragmentProgram } from './in_memory_fragment_program.ts';
import { BINARY_OPERATIONS } from './in_memory_operations.ts';
import { InMemoryTableColumns } from './in_memory_table_columns.ts';
import { integerValueType } from './in_memory_type.ts';
import type { InMemoryOp } from './in_memory_type_rules.ts';
import { PlanCodeBuilder } from './plan_code.ts';
import { perExecutionFragmentUse } from './plan_fragments.ts';
import type { InMemoryQueryPlan } from './query_plan.ts';
import { STANDARD_IN_MEMORY_RULES } from './type_rules/standard_rules.ts';
import { typeInMemoryPlan, type TypedPlan } from './type_in_memory_plan.ts';
import { COLUMN_READS, type PlanExpr } from './untyped_plan.ts';

/** A table `t` with the Int64 columns `x` and `y`. */
const SCHEMAS: ReadonlyMap<string, InMemoryTableColumns> = new Map([
  [
    't',
    new InMemoryTableColumns({
      columns: new Set(['x', 'y']),
      unorderable: new Set<string>(),
      scalar_types: new Map([
        ['x', integerValueType(64, true)],
        ['y', integerValueType(64, true)],
      ]),
    }),
  ],
]);

const IN: InMemoryOp = { in: { negated: false, nulls: 'propagate' } };

/** The use of the fragment `x > 1`, filed in `fragments`, which holds one program per body. */
function comparison(code: PlanCodeBuilder, fragments: InMemoryFragmentProgram[]): PlanExpr {
  return perExecutionFragmentUse(
    {
      apply: {
        op: BINARY_OPERATIONS.greater_than,
        arguments: [code.name('x', COLUMN_READS), code.constant(1, integerValueType(64, true), 0)],
      },
    },
    { code, fragments },
  )!;
}

/**
 * The typed plan of `SELECT x > 1 AS v FROM t`, with `WHERE x > 1` when
 * `where` is set, whose fragment uses apply the programs of `fragments`.
 */
function typed(fragments: InMemoryFragmentProgram[], where: boolean): InMemoryQueryPlan {
  const code = new PlanCodeBuilder();
  const predicate = where ? comparison(code, fragments) : null;
  const item = comparison(code, fragments);
  const plan = rowSelectPlan({
    table: 't',
    code: code.finish(),
    fragments,
    where: predicate,
    items: [{ computed: { output: 'v', expression: item, windows: [], kind: 'case', call: null } }],
  });
  const result = typeInMemoryPlan(plan, SCHEMAS, STANDARD_IN_MEMORY_RULES, []);
  if (!('plan' in result)) {
    throw new Error(`The plan does not type: ${result.remote.keyword}`);
  }
  return result.plan;
}

/** The fragment codes of the plan's expressions, in the order the plan holds them. */
function codes(plan: InMemoryQueryPlan): InMemoryFragmentCode[] {
  const found: InMemoryFragmentCode[] = [];
  const visit = (value: unknown): void => {
    if (value instanceof InMemoryFragmentCode) {
      found.push(value);
    } else if (Array.isArray(value)) {
      value.forEach(visit);
    } else if (typeof value === 'object' && value !== null) {
      Object.values(value).forEach(visit);
    }
  };
  visit(plan);
  return found;
}

describe('fragment typing', () => {
  it('types a second role of a cached entry again from the use', () => {
    const shared: InMemoryFragmentProgram[] = [];
    const projected = typed(shared, false);
    const both = typed(shared, true);
    const again = typed(shared, true);
    expect({
      programs: shared.length,
      both: inlinedInMemoryFragments(both),
      sameCodes: codes(again).every((code, index) => code === codes(both)[index]),
      projectionCode: codes(both).includes(codes(projected)[0]!),
    }).toEqual({
      programs: 1,
      both: inlinedInMemoryFragments(typed([], true)),
      sameCodes: true,
      projectionCode: true,
    });
  });

  /**
   * The typing of `SELECT x IN (<items>) AS v FROM t` with `parameters`, whose
   * fragment use applies the programs of `fragments`. An item is the value
   * hole of a parameter index or a column name.
   */
  function membership(
    fragments: InMemoryFragmentProgram[],
    items: readonly (number | string)[],
    parameters: readonly number[],
  ): TypedPlan {
    const code = new PlanCodeBuilder();
    const type = integerValueType(64, true);
    const item = perExecutionFragmentUse(
      {
        apply: {
          op: IN,
          arguments: [
            code.name('x', COLUMN_READS),
            ...items.map((value) =>
              typeof value === 'number'
                ? code.parameter(value, type)
                : code.name(value, COLUMN_READS),
            ),
          ],
        },
      },
      { code, fragments },
    )!;
    const plan = rowSelectPlan({
      table: 't',
      code: code.finish(),
      fragments,
      where: null,
      items: [
        { computed: { output: 'v', expression: item, windows: [], kind: 'case', call: null } },
      ],
    });
    return typeInMemoryPlan(plan, SCHEMAS, STANDARD_IN_MEMORY_RULES, parameters);
  }

  it('types an IN over value holes once for all their values, and not for a column item', () => {
    const shared: InMemoryFragmentProgram[] = [];
    const typings = [
      membership(shared, [0, 1], [1, 2]),
      membership(shared, [0, 1], [3, 4]),
      membership(shared, ['y', 0], [3]),
    ];
    const [first, second, column] = typings.map((typing) =>
      'plan' in typing ? typing : undefined,
    );
    expect({
      programs: shared.length,
      sameCode: codes(second!.plan)[0] === codes(first!.plan)[0],
      readsOtherValues: first!.reads.matches([7, 8]),
      column,
    }).toEqual({ programs: 1, sameCode: true, readsOtherValues: true, column: undefined });
  });
});
