import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import type {
  ExprRangeQueryInput,
  ExprRangeQueryOperatorInput,
} from '@noemata/frames-schema/blocks/nodes/expressions/query/range_query_schema.ts';
import type { ContextQueryOptions } from '@noemata/frames-schema/blocks/nodes/expressions/query/query_schema.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { AuthoredQueryExpression } from './authored_query_expression.ts';
import { normalizeQueryOperatorInput } from './query_operator_input.ts';

/**
 * Compiler for `@expr/range_query`.
 *
 * Strict variant of `@expr/query`: requires `TimerangeContext` to be
 * set in the surrounding context and throws otherwise (the assertion
 * lives in `lowerQueryExpression`). Use it when downstream behaviour
 * depends on a real time window being applied.
 *
 * Also accepts its operator invocation, `[from, props]`, folding the injected
 * value in as the driving relation exactly as `@expr/query` does.
 *
 * Returns `Observable<Table>`.
 */
class RangeQueryExpression extends AuthoredQueryExpression<
  ExprRangeQueryInput | [Expression, ExprRangeQueryOperatorInput]
> {
  constructor(env: ExpressionEnvironment) {
    super(env, '@expr/range_query');
  }

  protected normalize(input: ExprRangeQueryInput | [Expression, ExprRangeQueryOperatorInput]) {
    return normalizeQueryOperatorInput<ContextQueryOptions>('@expr/range_query', input);
  }
}

export default RangeQueryExpression;
