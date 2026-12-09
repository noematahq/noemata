import type { QueryObject, QueryText } from '@noemata/sql/query_fragment.ts';
import { ts } from '@noemata/tinyschema';
import { blocksDocument } from '../../../../schema_documents.ts';
import {
  contextQueryInputSchema,
  contextQueryOperatorInputSchema,
  type ContextQueryOptions,
  type ExprQueryOperatorInput,
} from './query_schema.ts';
import type { ExpressionStructuredQuery } from './expression_structured_query.ts';

/**
 * Input for `@expr/range_query`. Same shape as `@expr/query`, but bound
 * strictly to the surrounding `TimerangeContext` — the compiler throws
 * when no context timerange is in scope. Use it when downstream behavior
 * depends on a real time window (e.g. range stats).
 *
 * - A `QueryText` (plain SQL string)
 * - A `QueryObject` (`{ sql, parameters? }`) with optional `resolution`
 * - A `StructuredQuery` (`{ from, select }`) with optional `resolution`
 *
 * The `resolution` controls time-bucket granularity (`'low'` or `'high'`).
 *
 * @example
 * ```json
 * { "@expr/range_query": "SELECT avg(Duration) FROM spans" }
 * { "@expr/range_query": { "sql": "SELECT ...", "resolution": "high" } }
 * { "@expr/range_query": { "sql": "SELECT ...", "parameters": { "x": 1 }, "resolution": "high" } }
 * { "@expr/range_query": { "from": "spans", "select": { "avg_duration": "avg(Duration)" } } }
 * ```
 */
export type ExprRangeQueryInput =
  QueryText | ((QueryObject | ExpressionStructuredQuery) & ContextQueryOptions);

export type ExprRangeQuery = {
  '@expr/range_query': ExprRangeQueryInput;
};

export const exprRangeQuerySchema = ts.exact<ExprRangeQuery>()(
  blocksDocument.def(
    'ExprRangeQuery',
    ts.robject({
      '@expr/range_query': ts.lazy(() => contextQueryInputSchema),
    }),
  ),
);

/** Query steps may inherit the incoming relation or select an explicit source. */
export type ExprRangeQueryOperatorInput = ExprQueryOperatorInput;

export type ExprRangeQueryOperator = {
  '@expr/range_query': ExprRangeQueryOperatorInput;
};

export const exprRangeQueryOperatorSchema = ts.exact<ExprRangeQueryOperator>()(
  blocksDocument.def(
    'ExprRangeQueryOperator',
    ts.robject({
      '@expr/range_query': ts.lazy(() => contextQueryOperatorInputSchema),
    }),
  ),
);
