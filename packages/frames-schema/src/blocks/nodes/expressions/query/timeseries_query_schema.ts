import { ts } from '@noemata/tinyschema';
import { blocksDocument } from '../../../../schema_documents.ts';
import {
  timeseriesQueryInputSchema,
  timeseriesQueryOperatorInputSchema,
  type ExprTimeseriesQueryInput,
  type ExprTimeseriesQueryOperatorInput,
} from './query_schema.ts';

export type { ExprTimeseriesQueryInput, ExprTimeseriesQueryOperatorInput };

/**
 * `@expr/timeseries_query` — a query that returns one row per time bucket.
 * Follows the same progressive-disclosure pattern as `@expr/query`
 * ({@link ExprTimeseriesQueryInput}): a `QueryText`, a `QueryObject`, or a
 * structured body, each optionally carrying `resolution` /
 * `timerange.transform`.
 *
 * Resolution defaults to `'high'` when not specified and controls
 * time-bucket granularity; unlike the other tags it cannot be `'none'`,
 * since a timeseries is defined by its buckets.
 *
 * @example
 * ```json
 * { "@expr/timeseries_query": "SELECT _time_bucket, avg(Duration) FROM spans GROUP BY _time_bucket" }
 * { "@expr/timeseries_query": { "sql": "SELECT ...", "resolution": "low" } }
 * { "@expr/timeseries_query": { "from": "spans", "select": { "avg_duration": "avg(Duration)" }, "resolution": "high" } }
 * ```
 */
export type ExprTimeseriesQuery = {
  '@expr/timeseries_query': ExprTimeseriesQueryInput;
};

export const exprTimeseriesQuerySchema = ts.exact<ExprTimeseriesQuery>()(
  blocksDocument.def(
    'ExprTimeseriesQuery',
    ts.robject({
      '@expr/timeseries_query': ts.lazy(() => timeseriesQueryInputSchema),
    }),
  ),
);

/** Query steps may inherit the incoming relation or select an explicit source. */
export type ExprTimeseriesQueryOperator = {
  '@expr/timeseries_query': ExprTimeseriesQueryOperatorInput;
};

export const exprTimeseriesQueryOperatorSchema = ts.exact<ExprTimeseriesQueryOperator>()(
  blocksDocument.def(
    'ExprTimeseriesQueryOperator',
    ts.robject({
      '@expr/timeseries_query': ts.lazy(() => timeseriesQueryOperatorInputSchema),
    }),
  ),
);
