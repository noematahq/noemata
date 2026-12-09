import type { FromExternalVariant } from '@noemata/std/variant.ts';
import { isExpression, parseExpression } from '@noemata/frames-schema/blocks/expression.ts';
import type { ExprQuery } from '@noemata/frames-schema/blocks/nodes/expressions/query/query_schema.ts';
import type { ExprRangeQuery } from '@noemata/frames-schema/blocks/nodes/expressions/query/range_query_schema.ts';
import type { ExprTimeseriesQuery } from '@noemata/frames-schema/blocks/nodes/expressions/query/timeseries_query_schema.ts';
import type { ExprUnboundQuery } from '@noemata/frames-schema/blocks/nodes/expressions/query/unbound_query_schema.ts';

/**
 * The four `@expr/*` query tag inputs, as the shape a caller hands to
 * {@link useQuery} / {@link useResolvedQuery} or the compiler. The body's value
 * positions carry the wider `ExpressionStructuredQuery` — an expression, a
 * literal, or a pre-built `QueryExpressionNode` — so an authored body and a
 * code-composed body share one type. The node arm has no JSON representation;
 * the `exprUnboundQuerySchema`, `exprQuerySchema`, `exprRangeQuerySchema`, and
 * `exprTimeseriesQuerySchema` bind the authored subset.
 */
export type AnyQueryExpression =
  ExprUnboundQuery | ExprQuery | ExprRangeQuery | ExprTimeseriesQuery;

/**
 * The union of every query tag's input value — the second argument to
 * {@link useQuery} / {@link useResolvedQuery}. Those hooks take the union
 * (rather than a per-tag `input` keyed to the `type` argument) so a caller
 * forwarding a generic tag's input compiles: the tag inputs are no longer
 * mutually assignable now that `@expr/timeseries_query` forbids
 * `resolution: 'none'`, which defeats the distributive per-tag typing. The
 * per-tag `type ↔ input` pairing is still enforced upstream, where each
 * query instance class hard-codes its tag.
 */
export type AnyQueryInputValue = FromExternalVariant<AnyQueryExpression>['value'];

export function isAnyQueryExpression(value: unknown): value is AnyQueryExpression {
  if (!isExpression(value)) {
    return false;
  }
  const { type } = parseExpression(value);

  return (
    type === '@expr/unbound_query' ||
    type === '@expr/query' ||
    type === '@expr/range_query' ||
    type === '@expr/timeseries_query'
  );
}
