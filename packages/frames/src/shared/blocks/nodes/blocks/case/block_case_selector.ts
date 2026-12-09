import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { BlockCaseInput } from '@noemata/frames-schema/blocks/nodes/blocks/case/case_schema.ts';
import type { ExprCaseInput } from '@noemata/frames-schema/blocks/nodes/expressions/case/case_schema.ts';
import type { ExprLiteral } from '@noemata/frames-schema/blocks/nodes/expressions/literal/literal_schema.ts';

/**
 * The `@expr/case` input that selects the block of a `@block/case`: the same
 * case, with each block wrapped in `@expr/literal`.
 */
export function blockCaseSelector(input: BlockCaseInput): ExprCaseInput<Block> {
  const literal = (block: Block): ExprLiteral<Block> => ({ '@expr/literal': block });
  const optional = (block: Block | undefined) => (block === undefined ? undefined : literal(block));
  if ('lookup' in input) {
    const { from, cases = {}, null: none, default: fallback } = input.lookup;
    return {
      lookup: {
        from,
        cases: Object.fromEntries(
          Object.entries(cases).map(([key, block]) => [key, literal(block)]),
        ),
        null: optional(none),
        default: optional(fallback),
      },
    };
  }
  const { from, branches, else: fallback } = input.when;
  return {
    when: {
      from,
      branches: branches.map((branch) => ({ ...branch, then: literal(branch.then) })),
      else: optional(fallback),
    },
  };
}
