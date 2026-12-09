import { distinctUntilChanged, map } from 'rxjs';
import { normalizeOperableExpressionInput } from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import type { ExprFnInput } from '@noemata/frames-schema/blocks/nodes/expressions/_fn/_fn_schema.ts';
import { shallowEqual } from '../../../util/shallow_equal.ts';
import { pipedExpression } from '../piped_expression.ts';

/**
 * `@expr/_fn`: the callback's return value for each resolved value of `from`.
 * The callback runs only when the resolved value changes (reference equality).
 *
 * Accepts the tuple form `[from, { callback }]`, the object form
 * `{ from, callback }`, and the operator form `{ '@expr/_fn': { callback } }`
 * inside `@expr/pipeline`.
 */
const FnExpression = pipedExpression({
  read: (input: ExprFnInput) => normalizeOperableExpressionInput(input),
  // The callback runs again only for a new value or a new callback.
  operator: () => (pairs$) =>
    pairs$.pipe(
      distinctUntilChanged((previous, next) => shallowEqual(previous, next)),
      map(([{ callback }, value]) => callback(value)),
    ),
});

export default FnExpression;
