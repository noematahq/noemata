import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import type {
  ContextQueryOptions,
  ExprQueryInput,
  ExprQueryOperatorInput,
} from '@noemata/frames-schema/blocks/nodes/expressions/query/query_schema.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { AuthoredQueryExpression } from './authored_query_expression.ts';
import { normalizeQueryOperatorInput } from './query_operator_input.ts';

/** Compiles and executes `@expr/query` with the active timerange and resolution. */
class QueryExpression extends AuthoredQueryExpression<
  ExprQueryInput | [Expression, ExprQueryOperatorInput]
> {
  constructor(env: ExpressionEnvironment) {
    super(env, '@expr/query');
  }

  protected normalize(input: ExprQueryInput | [Expression, ExprQueryOperatorInput]) {
    return normalizeQueryOperatorInput<ContextQueryOptions>('@expr/query', input);
  }
}

export default QueryExpression;
