import { unnestTable } from '@noemata/table/ops/unnest.ts';
import { normalizeOperableExpressionInput } from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import type { ExprUnnestInput } from '@noemata/frames-schema/blocks/nodes/expressions/unnest/unnest_schema.ts';
import { expectTable } from '../../../../values/lift.ts';
import { pipedExpression } from '../piped_expression.ts';

/** `@expr/unnest`: the source table with one row per element of `column`. */
const UnnestExpression = pipedExpression({
  read: (input: ExprUnnestInput) => normalizeOperableExpressionInput(input),
  project: ({ column }, value) => unnestTable(expectTable(value), column),
});

export default UnnestExpression;
