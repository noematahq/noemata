import { expect, it } from 'vitest';
import type { InMemoryFragmentProgram } from '@noemata/sql/plan/in_memory_fragment_program.ts';
import { InMemoryTableColumns } from '@noemata/sql/plan/in_memory_table_columns.ts';
import { integerValueType, scalarValueType } from '@noemata/sql/plan/in_memory_type.ts';
import { PlanCodeBuilder } from '@noemata/sql/plan/plan_code.ts';
import { perExecutionFragmentUse } from '@noemata/sql/plan/plan_fragments.ts';
import { typeInMemoryPlan } from '@noemata/sql/plan/type_in_memory_plan.ts';
import { COLUMN_READS, type PlanLowered } from '@noemata/sql/plan/untyped_plan.ts';
import { rowSelectPlan } from '@noemata/sql/testing/row_select_plan.ts';
import { CLICKHOUSE_OP } from './engine/clickhouse_operations.ts';
import { CLICKHOUSE_IN_MEMORY_RULES } from './in_memory_rules.ts';

const schemas = new Map([
  [
    'ext',
    new InMemoryTableColumns({
      columns: new Set(['ms']),
      unorderable: new Set(),
      scalar_types: new Map([['ms', integerValueType(64, true)]]),
    }),
  ],
]);

/**
 * The typed code of `SELECT fromUnixTimestamp64Milli(ms, {zone:String}) AS v FROM ext`
 * for `zone`, over `fragments`.
 */
function typedCode(fragments: InMemoryFragmentProgram[], zone: string): object {
  const code = new PlanCodeBuilder();
  const item = perExecutionFragmentUse(
    {
      apply: {
        op: CLICKHOUSE_OP.from_epoch_millis,
        arguments: [code.name('ms', COLUMN_READS), code.parameter(0, scalarValueType('string'))],
      },
    },
    { code, fragments },
  )!;
  const typed = typeInMemoryPlan(
    rowSelectPlan({
      table: 'ext',
      code: code.finish(),
      fragments,
      where: null,
      items: [
        { computed: { output: 'v', expression: item, windows: [], kind: 'case', call: null } },
      ],
    }),
    schemas,
    CLICKHOUSE_IN_MEMORY_RULES,
    [zone],
  );
  if (!('plan' in typed)) {
    throw new Error(`The plan does not type: ${typed.remote.keyword}`);
  }
  for (const operation of typed.plan.operations) {
    if ('compute' in operation) {
      const { expression } = operation.compute.columns[0]!;
      if ('fragment' in expression) {
        return expression.fragment.code;
      }
    }
  }
  throw new Error('The plan has no fragment use');
}

it('keeps the typed code of a fragment for every time zone that executions cycle through', () => {
  const fragments: InMemoryFragmentProgram[] = [];
  const zones = Array.from({ length: 17 }, (_, index) =>
    index < 13 ? `Etc/GMT+${index}` : `Etc/GMT-${index - 12}`,
  );
  const passes = [zones, zones, zones].map((pass) =>
    pass.map((zone) => typedCode(fragments, zone)),
  );
  expect({
    programs: fragments.length,
    codes: new Set(passes.flat()).size,
    same: passes[1]!.every((code, index) => code === passes[0]![index]),
  }).toEqual({ programs: 1, codes: 17, same: true });
});

/**
 * The typed code of a fragment body that tests column `ms` against value
 * holes with `values`, and with `sum` also requires `ms < ms + <first hole>`.
 */
function typedInCode(
  fragments: InMemoryFragmentProgram[],
  values: readonly number[],
  sum: boolean,
): object {
  const code = new PlanCodeBuilder();
  const holes = values.map((_, index) => code.parameter(index, null));
  const member: PlanLowered = {
    apply: {
      op: { in: { negated: false, nulls: 'propagate' } },
      arguments: [code.name('ms', COLUMN_READS), ...holes],
    },
  };
  const body: PlanLowered = sum
    ? {
        apply: {
          op: { and: {} },
          arguments: [
            member,
            {
              apply: {
                op: { compare: { operator: 'less_than' } },
                arguments: [
                  code.name('ms', COLUMN_READS),
                  {
                    apply: {
                      op: { arithmetic: { operator: 'add' } },
                      arguments: [code.name('ms', COLUMN_READS), holes[0]!],
                    },
                  },
                ],
              },
            },
          ],
        },
      }
    : member;
  const item = perExecutionFragmentUse(body, { code, fragments })!;
  const typed = typeInMemoryPlan(
    rowSelectPlan({
      table: 'ext',
      code: code.finish(),
      fragments,
      where: null,
      items: [
        { computed: { output: 'v', expression: item, windows: [], kind: 'case', call: null } },
      ],
    }),
    schemas,
    CLICKHOUSE_IN_MEMORY_RULES,
    values,
  );
  if (!('plan' in typed)) {
    throw new Error(`The plan does not type: ${typed.remote.keyword}`);
  }
  for (const operation of typed.plan.operations) {
    if ('compute' in operation) {
      const { expression } = operation.compute.columns[0]!;
      if ('fragment' in expression) {
        return expression.fragment.code;
      }
    }
  }
  throw new Error('The plan has no fragment use');
}

it('keeps one typed code of an IN list for items of every integer width', () => {
  const fragments: InMemoryFragmentProgram[] = [];
  // Each of ten items is a `UInt8` (1) or a `UInt16` (300): 1,024 combinations of types.
  const combinations = Array.from({ length: 1024 }, (_, bits) =>
    Array.from({ length: 10 }, (_, index) => (((bits >> index) & 1) === 1 ? 300 : 1)),
  );
  const codes = new Set(combinations.map((values) => typedInCode(fragments, values, false)));
  expect({ programs: fragments.length, codes: codes.size }).toEqual({ programs: 1, codes: 1 });
});

it('types an IN list again for an item whose width another operation of the body reads', () => {
  const fragments: InMemoryFragmentProgram[] = [];
  const codes = [
    [1, 2],
    [300, 2],
    [1, 300],
    [1, 2],
  ].map((values) => typedInCode(fragments, values, true));
  expect({
    programs: fragments.length,
    codes: new Set(codes).size,
    again: codes[3] === codes[0],
    second: codes[2] === codes[0],
  }).toEqual({ programs: 1, codes: 2, again: true, second: true });
});
