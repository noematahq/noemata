import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import type { TimeseriesQueryOptions } from '@noemata/frames-schema/blocks/nodes/expressions/query/query_schema.ts';
import type {
  ExprTimeseriesQueryInput,
  ExprTimeseriesQueryOperatorInput,
} from '@noemata/frames-schema/blocks/nodes/expressions/query/timeseries_query_schema.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { AuthoredQueryExpression } from './authored_query_expression.ts';
import { normalizeQueryOperatorInput } from './query_operator_input.ts';

/**
 * Compiler for `@expr/timeseries_query`.
 *
 * Like `@expr/range_query` it requires `TimerangeContext` (throwing
 * otherwise) and additionally defaults `resolution` to `'high'`. For
 * structured input it prepends `_time_bucket` to `group_by`
 * (idempotently) so the result has one row per bucket per group;
 * `prependMissingGroupByDimensions` mirrors that into the SELECT projection.
 * Raw SQL inputs pass through unchanged — the caller is responsible
 * for `_time_bucket` in their own SELECT / GROUP BY.
 *
 * Also accepts its operator invocation, `[from, props]`, folding the injected
 * value in as the driving relation. The step is structured by definition, so
 * `_time_bucket` is prepended there too.
 *
 * Returns `Observable<Table>`.
 */
class TimeseriesQueryExpression extends AuthoredQueryExpression<
  ExprTimeseriesQueryInput | [Expression, ExprTimeseriesQueryOperatorInput]
> {
  constructor(env: ExpressionEnvironment) {
    super(env, '@expr/timeseries_query');
  }

  protected normalize(
    input: ExprTimeseriesQueryInput | [Expression, ExprTimeseriesQueryOperatorInput],
  ) {
    return normalizeQueryOperatorInput<TimeseriesQueryOptions>('@expr/timeseries_query', input);
  }
}

export default TimeseriesQueryExpression;
