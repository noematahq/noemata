import { expect, it } from 'vitest';
import { planExprView } from '../testing/plan_code_view.ts';
import { rowSelectPlan } from '../testing/row_select_plan.ts';
import { InMemoryFragmentProgram } from './in_memory_fragment_program.ts';
import { COALESCE } from './in_memory_operations.ts';
import { InMemoryTableColumns } from './in_memory_table_columns.ts';
import { scalarValueType } from './in_memory_type.ts';
import { PlanCodeBuilder } from './plan_code.ts';
import { keptFragmentUse, perExecutionFragmentUse } from './plan_fragments.ts';
import { typeInMemoryPlan } from './type_in_memory_plan.ts';
import { STANDARD_IN_MEMORY_RULES } from './type_rules/standard_rules.ts';
import {
  COLUMN_READS,
  type PlanBody,
  type PlanExpr,
  type PlanLowered,
  type UntypedProjectionItem,
} from './untyped_plan.ts';

const coalesce = (...operands: PlanLowered[]): PlanLowered => ({
  apply: { op: COALESCE, arguments: operands },
});

const read = (identifier: string) => ({ name: expect.objectContaining({ identifier }) });

/** The body of `coalesce` over its first argument twice. */
const TWICE: PlanBody = {
  apply: { op: COALESCE, arguments: [{ argument: { index: 0 } }, { argument: { index: 0 } }] },
};

it('plans equal bodies of one planning as one fragment and equal leaves as one argument', () => {
  const code = new PlanCodeBuilder();
  const fragments: InMemoryFragmentProgram[] = [];
  const a = code.name('a', COLUMN_READS);
  const b = code.name('b', COLUMN_READS);
  const uses = [coalesce(a, a), coalesce(b, b), coalesce(a, b)].map((lowered) =>
    perExecutionFragmentUse(lowered, { code, fragments }),
  );
  const finished = code.finish();
  expect({
    uses: uses.map((use) => planExprView(finished, use!)),
    bodies: fragments.map(({ body }) => body),
  }).toEqual({
    uses: [
      { fragment: { index: 0, arguments: [read('a')] } },
      { fragment: { index: 0, arguments: [read('b')] } },
      { fragment: { index: 1, arguments: [read('a'), read('b')] } },
    ],
    bodies: [
      TWICE,
      {
        apply: {
          op: COALESCE,
          arguments: [{ argument: { index: 0 } }, { argument: { index: 1 } }],
        },
      },
    ],
  });
});

it('plans the uses of a kept program as one fragment, apart from an equal body of the planning', () => {
  const code = new PlanCodeBuilder();
  const fragments: InMemoryFragmentProgram[] = [];
  const kept = new InMemoryFragmentProgram(TWICE, true);
  const keptUse = (identifier: string): PlanExpr => {
    const mark = code.mark();
    code.push(code.name(identifier, COLUMN_READS));
    return keptFragmentUse(kept, mark, { code, fragments });
  };
  const a = code.name('a', COLUMN_READS);
  const uses = [
    keptUse('a'),
    keptUse('b'),
    perExecutionFragmentUse(coalesce(a, a), { code, fragments })!,
  ];
  const finished = code.finish();
  expect({
    uses: uses.map((use) => planExprView(finished, use)),
    kept: fragments.map((fragment) => fragment === kept),
  }).toEqual({
    uses: [
      { fragment: { index: 0, arguments: [read('a')] } },
      { fragment: { index: 0, arguments: [read('b')] } },
      { fragment: { index: 1, arguments: [read('a')] } },
    ],
    kept: [true, false],
  });
});

it('types a fragment once per argument types, across uses and typings', () => {
  const code = new PlanCodeBuilder();
  const fragments: InMemoryFragmentProgram[] = [];
  const computed = (output: string, identifier: string): UntypedProjectionItem => {
    const operand = code.name(identifier, COLUMN_READS);
    const expression = perExecutionFragmentUse(coalesce(operand, operand), { code, fragments })!;
    return { computed: { output, expression, windows: [], kind: 'coalesce', call: null } };
  };
  const items = [computed('x', 'a'), computed('y', 'b')];
  const plan = rowSelectPlan({ table: 'ext', code: code.finish(), fragments, where: null, items });
  /** The typed code of each computed column of `plan` over columns of `kind`. */
  const typedCodes = (kind: 'number' | 'bigint'): unknown[] => {
    const type = scalarValueType(kind);
    const columns = new InMemoryTableColumns({
      columns: new Set(['a', 'b']),
      unorderable: new Set(),
      scalar_types: new Map([
        ['a', type],
        ['b', type],
      ]),
    });
    const typed = typeInMemoryPlan(plan, new Map([['ext', columns]]), STANDARD_IN_MEMORY_RULES, []);
    if (!('plan' in typed)) {
      throw new Error(typed.remote.reason);
    }
    return typed.plan.operations.flatMap((operation) =>
      'compute' in operation
        ? operation.compute.columns.map(({ expression }) =>
            'fragment' in expression ? expression.fragment.code : null,
          )
        : [],
    );
  };
  const [numberX, numberY] = typedCodes('number');
  const [bigintX] = typedCodes('bigint');
  const [againX] = typedCodes('number');
  expect({
    typed: numberX !== null && numberX !== undefined,
    sharedAcrossUses: numberX === numberY,
    otherTypes: numberX === bigintX,
    sharedAcrossTypings: numberX === againX,
  }).toEqual({ typed: true, sharedAcrossUses: true, otherTypes: false, sharedAcrossTypings: true });
});
