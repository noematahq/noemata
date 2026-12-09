import { nestTable } from '@noemata/table/ops/nest.ts';
import { normalizeOperableExpressionInput } from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import type { ExprNestInput } from '@noemata/frames-schema/blocks/nodes/expressions/nest/nest_schema.ts';
import { expectTable } from '../../../../values/lift.ts';
import { shallowEqual } from '../../../util/shallow_equal.ts';
import { pipedExpression } from '../piped_expression.ts';

/** `@expr/nest`: the source table grouped by `by`, with each group's rows nested under `into`. */
const NestExpression = pipedExpression({
  read: (input: ExprNestInput) => normalizeOperableExpressionInput(input),
  // A re-created `by` array with the same keys keeps the operator.
  sameProps: (previous, next) =>
    previous.into === next.into && shallowEqual(keyList(previous.by), keyList(next.by)),
  project: ({ by, into }, value) => nestTable(expectTable(value), keyList(by), into),
});

function keyList(by: string | string[]): string[] {
  return typeof by === 'string' ? [by] : by;
}

export default NestExpression;
