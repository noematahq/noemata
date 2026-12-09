import type { Resolution, ResolutionOrNone } from '@noemata/std/resolution.ts';
import { resolutionOrNoneSchema, resolutionSchema } from '@noemata/std/resolution.ts';
import type { QueryObject, QueryText } from '@noemata/sql/query_fragment.ts';
import { queryObjectSchema, queryTextSchema } from '@noemata/sql/query_fragment.ts';
import type { TimerangeShift, TimerangeTransform } from '@noemata/std/timerange/timerange_types.ts';
import {
  timerangeShiftSchema,
  timerangeTransformSchema,
} from '@noemata/std/timerange/timerange_types.ts';
import type { Definition, Schema } from '@noemata/tinyschema';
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
  expressionStructuredQueryOperatorSchema,
  expressionStructuredQuerySchema,
  type ExpressionStructuredQuery,
  type ExpressionStructuredQueryOperator,
} from './expression_structured_query.ts';

/**
 * A `resolution` query option that is {@link Expressible} and admits
 * `'none'` (an explicit unbucketed read). Used by `@expr/query`,
 * `@expr/range_query`, and `@expr/unbound_query`.
 */
export type ExpressibleResolutionOrNone = Expressible<ResolutionOrNone>;

export const expressibleResolutionOrNoneSchema = asExpressibleSchema(
  'ExpressibleResolutionOrNone',
  resolutionOrNoneSchema,
);

/**
 * A `resolution` query option that is {@link Expressible} but does NOT
 * admit `'none'` — for `@expr/timeseries_query`, which is defined by its
 * buckets, so opting out of bucketing is a contradiction. The `'none'`
 * exclusion is a genuine type/schema difference (not a `not` overlay), so
 * offline validation rejects it directly; see {@link TimeseriesQueryOptions}.
 */
type ExpressibleResolution = Expressible<Resolution>;

const expressibleResolutionSchema = asExpressibleSchema('ExpressibleResolution', resolutionSchema);

/**
 * A window adjustment picked at runtime — the comparison period a paired query
 * comes from, say, following a "vs previous week / month" control instead of
 * being fixed per chart.
 */
export type ExpressibleTimerangeTransform = Expressible<TimerangeTransform>;

/**
 * The window transform a query level accepts. Owned by the blocks document so
 * a view table's `from` level in frame.json references this definition; the
 * db document cannot own it, since its `TimeUnit` is already emitted here.
 */
export const queryTimerangeTransformSchema = ts.exact<TimerangeTransform>()(
  blocksDocument.def('QueryTimerangeTransform', timerangeTransformSchema),
);

export const expressibleTimerangeTransformSchema = asExpressibleSchema(
  'ExpressibleTimerangeTransform',
  queryTimerangeTransformSchema,
);

/**
 * A window shift picked at runtime: the `shift` transform alone, for a
 * position that needs the shifted window to keep the current one's length
 * (a paired query's background).
 */
export type ExpressibleTimerangeShift = Expressible<TimerangeShift>;

export const expressibleTimerangeShiftSchema = asExpressibleSchema(
  'ExpressibleTimerangeShift',
  timerangeShiftSchema,
);

/**
 * Options shared by `@expr/query` and `@expr/range_query`, which read the
 * surrounding `TimerangeContext`.
 *
 * `resolution` controls time-bucket granularity (and, as `'none'`, opts out
 * of it); it is expressible so a query's granularity can be context- or
 * state-driven. `timerange.transform` shifts or expands the queried window —
 * it lives under `timerange` because it is an adjustment to the window, not a
 * query-level knob like `resolution`.
 */
export type ContextQueryOptions = AuthoredQueryExecutionOptions & {
  resolution?: ExpressibleResolutionOrNone;
  timerange?: {
    transform?: ExpressibleTimerangeTransform;
  };
};

export const contextSubqueryOptionsSchema = ts.exact<
  Omit<ContextQueryOptions, keyof AuthoredQueryExecutionOptions>
>()(
  blocksDocument.def(
    'ContextSubqueryOptions',
    ts.object({
      resolution: expressibleResolutionOrNoneSchema,
      timerange: ts.object(
        { transform: expressibleTimerangeTransformSchema },
        { additionalProperties: false },
      ),
    }),
  ),
);

/**
 * Options for `@expr/timeseries_query`: identical to {@link ContextQueryOptions}
 * except its `resolution` cannot be `'none'` (a timeseries is defined by its
 * buckets). The narrower `resolution` type — not a schema overlay — is what
 * rejects `'none'`, and it is why the timeseries query input is a distinct type
 * from the other tags (their inputs no longer stay mutually assignable, which
 * `useQuery`/`useResolvedQuery` accommodate at the one call site that forwards a
 * generic tag's input).
 */
export type TimeseriesQueryOptions = AuthoredQueryExecutionOptions & {
  resolution?: ExpressibleResolution;
  timerange?: {
    transform?: ExpressibleTimerangeTransform;
  };
};

export const timeseriesSubqueryOptionsSchema = ts.exact<
  Omit<TimeseriesQueryOptions, keyof AuthoredQueryExecutionOptions>
>()(
  blocksDocument.def(
    'TimeseriesSubqueryOptions',
    ts.object({
      resolution: expressibleResolutionSchema,
      timerange: ts.object(
        { transform: expressibleTimerangeTransformSchema },
        { additionalProperties: false },
      ),
    }),
  ),
);

const contextQueryOptionsSchema = blocksDocument.def(
  'ContextQueryOptions',
  ts.allOf([contextSubqueryOptionsSchema, ts.lazy(() => queryExecutionOptionsSchema)]),
);

const timeseriesQueryOptionsSchema = blocksDocument.def(
  'TimeseriesQueryOptions',
  ts.allOf([timeseriesSubqueryOptionsSchema, ts.lazy(() => queryExecutionOptionsSchema)]),
);

/**
 * Create a query body schema:
 * `QueryText | (QueryObject | ExpressionStructuredQuery) & TOptions`.
 *
 * Shared primitive for the four `@expr/*` query schemas. Each tag
 * passes its own per-tag `TOptions` schema
 * (`contextQueryOptionsSchema` for the three context-bound tags,
 * `unboundQueryOptionsSchema` for `@expr/unbound_query`); the
 * structured body can nest other query expressions via
 * `ExpressionStructuredQuery`.
 */
export function createQuerySchema<TOptions>(
  options: Schema<TOptions>,
): Schema<QueryText | ((QueryObject | ExpressionStructuredQuery) & TOptions)> {
  return ts.oneOf([
    queryTextSchema,
    ts.allOf([queryObjectSchema, options], { unevaluatedProperties: false }),
    ts.allOf([ts.lazy(() => expressionStructuredQuerySchema), options], {
      unevaluatedProperties: false,
    }),
  ]);
}

/**
 * The body of a query tag in standalone position, parameterised by the tag's
 * own options. What {@link createQuerySchema} describes, as a type.
 */
export type QueryTagInput<TOptions> =
  QueryText | ((QueryObject | ExpressionStructuredQuery) & TOptions);

/** A structured query inherits the incoming relation unless SQL or `from` selects a source. */
export type QueryTagOperatorInput<TOptions> =
  (ExpressionStructuredQueryOperator & TOptions) | QueryTagInput<TOptions>;

/**
 * Create a query operator body schema, the operator counterpart of
 * {@link createQuerySchema}. Each tag passes the same `TOptions` schema it
 * passes there, so a tag's options mean the same thing in either position.
 */
export function createQueryOperatorSchema<TOptions>(
  options: Schema<TOptions>,
): Schema<QueryTagOperatorInput<TOptions>> {
  return ts.oneOf([
    ts.allOf([ts.lazy(() => expressionStructuredQueryOperatorSchema), options], {
      unevaluatedProperties: false,
    }),
    createQuerySchema(options),
  ]);
}

/**
 * Input for `@expr/query`.
 *
 * - A `QueryText` (plain SQL string)
 * - A `QueryObject` (`{ sql, parameters? }`) with optional
 *   `resolution` / `timerange.transform`
 * - An `ExpressionStructuredQuery` (`{ from, select, ... }`) with
 *   optional `resolution` / `timerange.transform`. `from:` and `with.cte`
 *   may contain nested query expressions; they are resolved recursively
 *   so each level applies its own `DBEngine.plan` context.
 *
 * Bound to the surrounding `TimerangeContext` when present; without
 * one, the query still runs but the timerange is omitted from the DB
 * context. `resolution` controls time-bucket granularity (`'low'` or
 * `'high'`); `timerange.transform` shifts or expands the queried window.
 *
 * @example
 * ```json
 * { "@expr/query": "SELECT avg(Duration) FROM spans" }
 * { "@expr/query": { "sql": "SELECT ...", "resolution": "high" } }
 * { "@expr/query": { "sql": "SELECT ...", "parameters": { "x": 1 } } }
 * { "@expr/query": { "from": "spans", "select": { "avg_duration": "avg(Duration)" } } }
 * { "@expr/query": { "from": "spans", "timerange": { "transform": { "shift": "previous_period" } } } }
 * ```
 */
export type ExprQueryInput =
  QueryText | ((QueryObject | ExpressionStructuredQuery) & ContextQueryOptions);

/**
 * Body schema shared by `@expr/query` and `@expr/range_query`: both bind
 * to the surrounding `TimerangeContext` and accept the same
 * `ContextQueryOptions` (`resolution` with `'none'`, `timerange.transform`).
 * Hoisted into a single def to avoid duplicating the ~800-byte oneOf at
 * each call site. `@expr/timeseries_query` uses
 * {@link timeseriesQueryInputSchema} instead, whose `resolution` admits
 * no `'none'`.
 */
export const contextQueryInputSchema: Definition<ExprQueryInput> = blocksDocument.def(
  'ContextQueryInput',
  createQuerySchema(ts.lazy(() => contextQueryOptionsSchema)),
);

/**
 * Input for `@expr/timeseries_query`. Like {@link ExprQueryInput} but with
 * {@link TimeseriesQueryOptions} — whose `resolution` excludes `'none'` — so a
 * literal `resolution: 'none'` is rejected by the type and the schema alike, no
 * overlay needed. Its options differing from the other tags' is why this is a
 * distinct input type.
 */
export type ExprTimeseriesQueryInput =
  QueryText | ((QueryObject | ExpressionStructuredQuery) & TimeseriesQueryOptions);

/**
 * Body schema for `@expr/timeseries_query` — the timeseries counterpart of
 * {@link contextQueryInputSchema}, differing only in that its `resolution`
 * option cannot be `'none'`.
 */
export const timeseriesQueryInputSchema: Definition<ExprTimeseriesQueryInput> = blocksDocument.def(
  'TimeseriesQueryInput',
  createQuerySchema(ts.lazy(() => timeseriesQueryOptionsSchema)),
);

export type ExprQuery = {
  '@expr/query': ExprQueryInput;
};
export const exprQuerySchema = ts.exact<ExprQuery>()(
  blocksDocument.def(
    'ExprQuery',
    ts.robject({
      '@expr/query': contextQueryInputSchema,
    }),
  ),
);

/**
 * Query steps accept standalone queries or inherit the incoming relation in a
 * from-less structured query. Joins and clauses use the selected relation.
 */
export type ExprQueryOperatorInput = QueryTagOperatorInput<ContextQueryOptions>;

/**
 * Operator body schema shared by `@expr/query` and `@expr/range_query`, the
 * operator counterpart of {@link contextQueryInputSchema}. Both tags accept
 * the same {@link ContextQueryOptions}, so they share one def rather than
 * repeating the `allOf`.
 */
export const contextQueryOperatorInputSchema: Definition<ExprQueryOperatorInput> =
  blocksDocument.def(
    'ContextQueryOperatorInput',
    createQueryOperatorSchema(ts.lazy(() => contextQueryOptionsSchema)),
  );

/**
 * Operator input for `@expr/timeseries_query` — the timeseries counterpart of
 * {@link ExprQueryOperatorInput}, differing only in that its `resolution`
 * option cannot be `'none'`.
 */
export type ExprTimeseriesQueryOperatorInput = QueryTagOperatorInput<TimeseriesQueryOptions>;

export const timeseriesQueryOperatorInputSchema: Definition<ExprTimeseriesQueryOperatorInput> =
  blocksDocument.def(
    'TimeseriesQueryOperatorInput',
    createQueryOperatorSchema(ts.lazy(() => timeseriesQueryOptionsSchema)),
  );

export type ExprQueryOperator = {
  '@expr/query': ExprQueryOperatorInput;
};

export const exprQueryOperatorSchema = ts.exact<ExprQueryOperator>()(
  blocksDocument.def(
    'ExprQueryOperator',
    ts.robject({
      '@expr/query': ts.lazy(() => contextQueryOperatorInputSchema),
    }),
  ),
);
