import type { QueryObject, QueryText } from '@noemata/sql/query_fragment.ts';
import type { TimeBound } from '@noemata/std/timerange/timerange_types.ts';
import { timeBoundSchema } from '@noemata/std/timerange/timerange_types.ts';
import { ts } from '@noemata/tinyschema';
import {
  asExpressibleSchema,
  type Expressible,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import {
  queryExecutionOptionsSchema,
  type AuthoredQueryExecutionOptions,
} from './query_execution_options.ts';
import {
  createQueryOperatorSchema,
  createQuerySchema,
  expressibleResolutionOrNoneSchema,
  expressibleTimerangeTransformSchema,
  type ExpressibleTimerangeTransform,
  type ExpressibleResolutionOrNone,
  type QueryTagOperatorInput,
} from './query_schema.ts';
import type { ExpressionStructuredQuery } from './expression_structured_query.ts';

/**
 * An `@expr/unbound_query` window bound: an absolute unix-ms `number`, a
 * {@link TimeBound} (date-math / ISO string, or a `{ value, unit }`
 * interval relative to now), or an `@expr/*` expression resolving to one
 * of those. Date-math and ISO keep a query portable — `"now-24h"` means
 * the same thing whenever it runs, where a frozen epoch-ms number does
 * not.
 */
type UnboundTimeBound = Expressible<number | TimeBound>;

const unboundTimeBoundSchema = asExpressibleSchema(
  'UnboundTimeBound',
  ts.oneOf([ts.number(), timeBoundSchema]),
);

/**
 * Options for `@expr/unbound_query`, which does not read `TimerangeContext`.
 * Its `timerange` carries the explicit window (`start`, and an optional
 * `end` that defaults to now) as well as an optional `transform`, so
 * everything about the queried window lives in one place — the same
 * `timerange.transform` the context-bound tags accept, plus the explicit
 * bounds this tag needs. `resolution`, and both bounds, are
 * {@link Expressible} so a window or granularity can be driven by context
 * or state; `resolution` also accepts `'none'` for an explicit unbucketed
 * read.
 */
export type UnboundQueryOptions = AuthoredQueryExecutionOptions & {
  resolution?: ExpressibleResolutionOrNone;
  timerange?: {
    start?: UnboundTimeBound;
    end?: UnboundTimeBound;
    transform?: ExpressibleTimerangeTransform;
  };
};

export const unboundSubqueryOptionsSchema = ts.exact<
  Omit<UnboundQueryOptions, keyof AuthoredQueryExecutionOptions>
>()(
  blocksDocument.def(
    'UnboundSubqueryOptions',
    ts.object({
      // `ts.lazy` so the tagged-query import cycle (`expressible.ts` →
      // `tagged_query.ts` → here → `query_schema.ts` → `expressible.ts`)
      // doesn't construct this slot before `expressibleResolutionOrNoneSchema`
      // is defined. See `reference_frames_schema_init_parallel_fragility`.
      resolution: ts.lazy(() => expressibleResolutionOrNoneSchema),
      timerange: ts.object(
        {
          start: unboundTimeBoundSchema,
          end: unboundTimeBoundSchema,
          transform: ts.lazy(() => expressibleTimerangeTransformSchema),
        },
        // `start` opens the window; `end` defaults to now, so it may be given
        // alone. `end` without `start` is half a window, not a default — a
        // mistake — so it stays dependent on `start`.
        { additionalProperties: false, dependentRequired: { end: ['start'] } },
      ),
    }),
  ),
);

const unboundQueryOptionsSchema = blocksDocument.def(
  'UnboundQueryOptions',
  ts.allOf([unboundSubqueryOptionsSchema, ts.lazy(() => queryExecutionOptionsSchema)]),
);

/**
 * Input for `@expr/unbound_query`.
 *
 * - A `QueryText` (plain SQL string)
 * - A `QueryObject` (`{ sql, parameters? }`) with optional `timerange` and `resolution`
 * - A `StructuredQuery` with optional `timerange` and `resolution`
 *
 * Unlike `@expr/query`, this expression does NOT read `TimerangeContext`.
 * Use it when the caller wants to control the timerange explicitly (or run
 * a query that is not bound to a surrounding range).
 *
 * @example
 * ```json
 * { "@expr/unbound_query": "SELECT avg(Duration) FROM spans" }
 * { "@expr/unbound_query": { "sql": "SELECT ...", "parameters": { "limit": 100 } } }
 * { "@expr/unbound_query": { "sql": "SELECT ...", "timerange": { "start": "now-24h" } } }
 * { "@expr/unbound_query": { "from": "spans", "select": { "avg_duration": "avg(Duration)" } } }
 * ```
 */
export type ExprUnboundQueryInput =
  QueryText | ((QueryObject | ExpressionStructuredQuery) & UnboundQueryOptions);

const exprUnboundQueryInputSchema = ts.exact<ExprUnboundQueryInput>()(
  blocksDocument.def('ExprUnboundQueryInput', createQuerySchema(unboundQueryOptionsSchema)),
);

export type ExprUnboundQuery = {
  '@expr/unbound_query': ExprUnboundQueryInput;
};

export const exprUnboundQuerySchema = ts.exact<ExprUnboundQuery>()(
  blocksDocument.def(
    'ExprUnboundQuery',
    ts.robject({
      '@expr/unbound_query': exprUnboundQueryInputSchema,
    }),
  ),
);

/** Query steps may inherit the incoming relation or select an explicit source. */
export type ExprUnboundQueryOperatorInput = QueryTagOperatorInput<UnboundQueryOptions>;

const exprUnboundQueryOperatorInputSchema = ts.exact<ExprUnboundQueryOperatorInput>()(
  blocksDocument.def(
    'ExprUnboundQueryOperatorInput',
    createQueryOperatorSchema(unboundQueryOptionsSchema),
  ),
);

export type ExprUnboundQueryOperator = {
  '@expr/unbound_query': ExprUnboundQueryOperatorInput;
};

export const exprUnboundQueryOperatorSchema = ts.exact<ExprUnboundQueryOperator>()(
  blocksDocument.def(
    'ExprUnboundQueryOperator',
    ts.robject({
      '@expr/unbound_query': exprUnboundQueryOperatorInputSchema,
    }),
  ),
);
