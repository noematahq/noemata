import type { ResolutionOrNone } from '@noemata/std/resolution.ts';
import { resolutionOrNoneSchema } from '@noemata/std/resolution.ts';
import type {
  QueryValueExpressionText,
  QueryTableExpression,
  QueryWhereExpression,
} from '@noemata/sql/structured_query.ts';
import {
  queryValueExpressionTextSchema,
  queryTableExpressionSchema,
  queryWhereExpressionSchema,
} from '@noemata/sql/structured_query.ts';
import { ts } from '@noemata/tinyschema';
import {
  asExpressibleSchema,
  type Expressible,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import {
  expressibleTimerangeShiftSchema,
  expressibleTimerangeTransformSchema,
  type ExpressibleTimerangeShift,
  type ExpressibleTimerangeTransform,
} from './query_schema.ts';

/**
 * Suffix the generated SQL gives a same-window background, and therefore a
 * name an authored `select` may not claim.
 */
export const BACKGROUND_SUFFIX = '__background';

/** A name an authored select may claim — anything but the reserved suffix. */
const selectName = ts.string({ pattern: `^(?!.*${BACKGROUND_SUFFIX}$).+$` });

/** An `alias -> expression` map with claimable names, shared by both select shapes. */
const aliasMap = ts.object(
  {},
  {
    additionalProperties: queryValueExpressionTextSchema,
    minProperties: 1,
    propertyNames: selectName,
  },
);

/**
 * One entry of a paired query's `select`: a bare expression, or an
 * `alias -> expression` map. The map needs no `as` key (which
 * {@link import('@noemata/sql/structured_query.ts').QuerySelectItem} does),
 * because a bare entry here is text-only — there is no object form for it to
 * be confused with.
 */
export type PairedQuerySelectItem =
  QueryValueExpressionText | Record<string, QueryValueExpressionText>;

const pairedQuerySelectItemSchema = ts.exact<PairedQuerySelectItem>()(
  blocksDocument.def(
    'PairedQuerySelectItem',
    ts.oneOf([ts.allOf([queryValueExpressionTextSchema, selectName]), aliasMap]),
  ),
);

/**
 * The metrics a paired query selects — a `QuerySelectClause` narrowed to text,
 * so a raw `sql:` body has no place on this tag.
 *
 * Every entry has to yield a **declared output name**, because that name is
 * what a background pairs against and what a consumer reads the pair back by.
 * A bare entry is its own name, which is how you select a view scalar or a
 * column without restating it:
 *
 * ```json
 * { "select": ["Cost", "ErrorRate", { "AvgDuration": "avg(Duration)" }] }
 * ```
 *
 * A bare *expression* names itself too — `"avg(Duration)"` comes back under
 * that literal text — so alias it unless you mean to reference it that way.
 */
export type PairedQuerySelect = PairedQuerySelectItem | PairedQuerySelectItem[];

const pairedQuerySelectSchema = ts.exact<PairedQuerySelect>()(
  blocksDocument.def(
    'PairedQuerySelect',
    ts.oneOf([
      ts.lazy(() => pairedQuerySelectItemSchema),
      ts.array(
        ts.lazy(() => pairedQuerySelectItemSchema),
        { minItems: 1 },
      ),
    ]),
  ),
);

/**
 * A background's `select`, keyed by the **foreground alias it stands against**
 * — `{ Errors: 'count()' }` makes `count()` the background of `Errors`. That
 * key is a reference to a name the foreground already declared, not a new
 * output name, which is why this stays a map where the foreground takes a
 * clause.
 */
type PairedQueryBackgroundSelect = Record<string, QueryValueExpressionText>;

const pairedQueryBackgroundSelectSchema = ts.exact<PairedQueryBackgroundSelect>()(
  blocksDocument.def('PairedQueryBackgroundSelect', aliasMap),
);

/** Background options: select another metric in the same window or shift the foreground metric to another window. */
export type PairedQueryBackground =
  { select: PairedQueryBackgroundSelect } | { timerange: { transform: ExpressibleTimerangeShift } };

const pairedQueryBackgroundSchema = ts.exact<PairedQueryBackground>()(
  blocksDocument.def(
    'PairedQueryBackground',
    ts.taggedUnion([
      ts.robject(
        { select: ts.lazy(() => pairedQueryBackgroundSelectSchema) },
        { additionalProperties: false },
      ),
      ts.robject(
        {
          timerange: ts.robject(
            { transform: ts.lazy(() => expressibleTimerangeShiftSchema) },
            { additionalProperties: false },
          ),
        },
        { additionalProperties: false },
      ),
    ]),
  ),
);

/**
 * Input for `@expr/paired_query` — one query body evaluated as a foreground
 * and, optionally, a background, returned side by side in a single table.
 *
 * Unlike the other context-bound tags this one is **structured-only**: it
 * needs declared `select` names to pair columns and to name the window
 * scalars. It binds to `TimerangeContext` when one is in scope but does not
 * require it — only a `timerange` background needs a window to shift, and
 * that is where the error is raised.
 *
 * `resolution` decides the shape: `'none'` returns the metrics as one scalar
 * row; a {@link Resolution} buckets them **and** folds each metric's
 * whole-window reading into the same column, so one column carries both grains
 * (`{ window, series }`, each a `foreground`/`background` pair when a background
 * is declared) and a stat takes its headline number and its sparkline from
 * **one** expression.
 *
 * The window reading is always its own unbucketed query, never a rollup of the
 * buckets: a bucketed context binds `_time_grain` to the bucket width, so a
 * rate would come back divided by the wrong amount of time, and non-decomposable
 * aggregates (quantiles, `uniq`) have no correct rollup at all. Hence the query
 * count — 1 body × up to 2 grains × up to 2 windows.
 *
 * @example
 * ```json
 * { "@expr/paired_query": {
 *     "from": "otel_traces",
 *     "select": { "Latency": "quantile(0.95)(Duration)" },
 *     "resolution": "low",
 *     "background": { "timerange": { "transform": { "shift": "previous_period" } } } } }
 * ```
 */
export interface ExprPairedQueryInput {
  from: QueryTableExpression;
  select: PairedQuerySelect;
  where?: QueryWhereExpression;
  /**
   * Which grain a paired query covers. `'none'` is the whole window in one row;
   * a {@link Resolution} buckets it. Required, because the grain is the query's
   * defining property — it decides what every row means, and leaving it implied
   * is how a whole-window number ends up read off a bucketed query.
   *
   * The same `'low' | 'high' | 'none'` vocabulary the base query tags accept
   * (see {@link ResolutionOrNone}); a paired query owns the mapping down to
   * `@expr/timeseries_query` (bucketed grains) vs `@expr/query` (the `'none'`
   * / whole-window grain).
   */
  resolution: ResolutionOrNone;
  timerange?: { transform?: ExpressibleTimerangeTransform };
  /** Absent — or resolving to `false` — yields the foreground alone. */
  background?: Expressible<PairedQueryBackground | false>;
}

export type ExprPairedQuery = {
  '@expr/paired_query': ExprPairedQueryInput;
};

const exprPairedQueryInputSchema = ts.exact<ExprPairedQueryInput>()(
  blocksDocument.def(
    'ExprPairedQueryInput',
    ts.object(
      {
        from: queryTableExpressionSchema,
        select: ts.lazy(() => pairedQuerySelectSchema),
        where: queryWhereExpressionSchema,
        resolution: resolutionOrNoneSchema,
        timerange: ts.object(
          { transform: ts.lazy(() => expressibleTimerangeTransformSchema) },
          { additionalProperties: false },
        ),
        background: ts.lazy(() =>
          asExpressibleSchema(
            'PairedQueryBackgroundInput',
            ts.oneOf([pairedQueryBackgroundSchema, ts.boolean(false)]),
          ),
        ),
      },
      {
        required: ['from', 'select', 'resolution'],
        additionalProperties: false,
        // A `timerange` background would have to apply its transform after
        // this query's own, and a query level carries one transform. Reject
        // the pair here so an authored frame fails
        // offline; a `background` bound to an expression resolves too late for
        // the schema to see, and is caught by the compiler instead.
        not: ts.object(
          {
            timerange: ts.object({ transform: ts.any() }, { required: ['transform'] }),
            background: ts.object({ timerange: ts.any() }, { required: ['timerange'] }),
          },
          { required: ['timerange', 'background'] },
        ),
      },
    ),
  ),
);

export const exprPairedQuerySchema = ts.exact<ExprPairedQuery>()(
  blocksDocument.def(
    'ExprPairedQuery',
    ts.robject({ '@expr/paired_query': ts.lazy(() => exprPairedQueryInputSchema) }),
  ),
);
