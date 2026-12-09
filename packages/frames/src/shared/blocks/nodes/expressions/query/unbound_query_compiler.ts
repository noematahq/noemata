import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import type {
  ExprUnboundQueryInput,
  ExprUnboundQueryOperatorInput,
  UnboundQueryOptions,
} from '@noemata/frames-schema/blocks/nodes/expressions/query/unbound_query_schema.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { AuthoredQueryExpression } from './authored_query_expression.ts';
import { normalizeQueryOperatorInput } from './query_operator_input.ts';

/** Compiles and executes `@expr/unbound_query` using its authored timerange and resolution. */
class UnboundQueryExpression extends AuthoredQueryExpression<
  ExprUnboundQueryInput | [Expression, ExprUnboundQueryOperatorInput]
> {
  constructor(env: ExpressionEnvironment) {
    super(env, '@expr/unbound_query');
  }

  protected normalize(input: ExprUnboundQueryInput | [Expression, ExprUnboundQueryOperatorInput]) {
    return normalizeQueryOperatorInput<UnboundQueryOptions>('@expr/unbound_query', input);
  }
}

export default UnboundQueryExpression;
