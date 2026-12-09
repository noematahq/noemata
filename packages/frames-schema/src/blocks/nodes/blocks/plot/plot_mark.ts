import type { ValuesType } from 'utility-types';
import type { Keys } from '@noemata/std-types/keys.ts';
import { ts, type Definition, type Schema } from '@noemata/tinyschema';
import {
  queryLimitClauseSchema,
  queryOrderByClauseSchema,
  queryWhereExpressionSchema,
  type QueryLimitClause,
  type QueryOrderByClause,
  type QueryWhereExpression,
} from '@noemata/sql/structured_query.ts';
import {
  asExpressibleSchema,
  expressibleDataTableSchema,
  expressibleStringSchema,
  type Expressible,
  type ExpressibleDataTable,
  type ExpressibleString,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import type { VizEmpty } from '@noemata/frames-schema/blocks/nodes/blocks/viz_empty.ts';
import { vizEmptySchema } from '@noemata/frames-schema/blocks/nodes/blocks/viz_empty.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import {
  channelConstantSchema,
  expressibleChannelSpecSchema,
  expressiblePlotChannelSchema,
  type ChannelConstant,
  type ChannelSpec,
  type ExpressibleChannelSpec,
  type ExpressiblePlotChannel,
} from '../channel/channel.ts';
import { expressionSchema, type Expression } from '../../expressions/index.ts';
import {
  changesDetectorOptionFields,
  type ChangesDetectorOptions,
} from '../../expressions/changes/changes_schema.ts';
import {
  densifyFillValueSchema,
  type DensifyFillValue,
} from '../../expressions/densify/densify_schema.ts';
import type { VizProps } from '../panel/panel_props.ts';
import type { Columns } from '../constants.ts';
import { columnsSchema } from '../constants.ts';
import { vizPropsSchema } from '../panel/panel_props.ts';
import {
  plotAnnotationsSchema,
  type PlotAnnotationsField,
} from './annotation/annotation_schema.ts';
import {
  plotContinuousXYScalesSchema,
  plotPathYScalesSchema,
  plotMagnitudeXScalesSchema,
  plotMagnitudeYScalesSchema,
  plotMatrixScalesSchema,
  type PlotContinuousXYScales,
  type PlotPathYScales,
  type PlotMagnitudeXScales,
  type PlotMagnitudeYScales,
  type PlotMatrixScales,
} from './plot_scale.ts';

/** The authored `fill`, which follows a control like the channels beside it. */
const expressibleDensifyFillSchema: Definition<ExpressibleDensifyFill> = asExpressibleSchema(
  'ExpressibleDensifyFill',
  densifyFillValueSchema,
);

/**
 * Marks for `@block/plot`. Each variant's suffix names the value/position axis
 * and requires that channel; channels live on the mark, `from` is required, and
 * `where` compiles into the query WHERE. `PlotMark` carries the mark's own
 * scales (single-mark plot); `PlotScalelessMark` omits them (used in `multi`,
 * which supplies one shared set of scales).
 */

/**
 * A value channel as *resolved* — one column/constant or a list (several
 * series). {@link ExpressiblePlotChannel} is the authored counterpart; the
 * reducer substitutes one for the other before the query is built.
 */
export type PlotChannel = ChannelSpec | ChannelSpec[];

const plotChannelSchema = expressiblePlotChannelSchema;

export type PlotCurve =
  | 'linear'
  | 'step'
  | 'step-after'
  | 'step-before'
  | 'basis'
  | 'cardinal'
  | 'catmull-rom'
  | 'natural'
  | 'monotone-x';

const plotCurveSchema = ts.exact<PlotCurve>()(
  blocksDocument.def(
    'PlotCurve',
    ts.string([
      'linear',
      'step',
      'step-after',
      'step-before',
      'basis',
      'cardinal',
      'catmull-rom',
      'natural',
      'monotone-x',
    ]),
  ),
);

/**
 * The mark's data block. `from` names the source; `where`, `order_by`, `limit`
 * shape the query the reducer builds over it. In view-table mode the channels
 * are SQL expressions that drive the SELECT / GROUP BY; in resolved-table mode
 * (a context key / query / inline data) the channels are column names and these
 * three still apply, executed in memory or pushed to the database.
 *
 * `from` is optional: a mark whose every channel is a constant (a fixed
 * threshold, a reference point) reads no data and needs no source. The schema
 * still requires `from` as soon as any channel is a column — see
 * {@link markFromRequirement}.
 */
export interface PlotMarkData {
  from?: ExpressibleDataTable;
  /**
   * Widened by an expression exactly as a structured query's own `where` is —
   * the mark's `where` becomes that query's `where`, so it needs no resolution
   * here: `walkQueryExpressions` lifts it out of the body the reducer builds.
   * An empty resolved predicate drops the clause.
   */
  where?: QueryWhereExpression | Expression;
  order_by?: QueryOrderByClause;
  limit?: QueryLimitClause;
  /**
   * The value an empty time bucket takes, overriding the default for the mark's
   * shape: `0` for a bar or an area, `null` — drawn as a break — for a line or a
   * heatmap cell. A value the query returned is kept as it is, a NULL included.
   *
   * Only a bucketed source has a grid to complete, and only a mark drawn along
   * it fills: a `dot` and a `rule` have no bucket axis, and a `rect` spans edges
   * it was given, so neither reads this.
   */
  fill?: ExpressibleDensifyFill;
}

/**
 * Series-mark-only field: annotate the mark's series with detected changes.
 * Kept off {@link PlotMarkData} so it doesn't cascade from a `multi`'s shared
 * data block onto every layer — change detection is a per-series opt-in.
 */
interface PlotMarkChanges {
  /**
   * Annotate the mark's series with detected changes. `true` runs
   * `@expr/changes` at its defaults over the mark's own value/axis/series;
   * an object passes the detector's knobs through. Sugars to one external
   * annotation reading from `@expr/query`-over-`@expr/changes` — a
   * severity-coloured rule at each detected change, with the change's
   * `kind` (`spike`, `step_up`, …) as an in-frame caption and tooltip
   * label.
   *
   * Authored on `line_y`, `area_y`, or `bar_y` — the marks that carry a
   * series the detector can scan. Not authorable on `multi` (it would
   * cascade indiscriminately) or on non-series marks.
   */
  changes?: PlotChangesInput;
}

/** @see {@link PlotMarkChanges.changes} */
export type PlotChangesInput = boolean | ChangesDetectorOptions;

const plotChangesInputSchema = ts.exact<PlotChangesInput>()(
  blocksDocument.def(
    'PlotChangesInput',
    ts.oneOf([ts.boolean(), ts.object(changesDetectorOptionFields)]),
  ),
);

/** @see {@link PlotMarkData.fill} */
export type ExpressibleDensifyFill = Expressible<DensifyFillValue>;

export const plotMarkDataFields: {
  from: Definition<ExpressibleDataTable>;
  where: Schema<QueryWhereExpression | Expression>;
  order_by: Definition<QueryOrderByClause>;
  limit: Definition<QueryLimitClause>;
  fill: Definition<ExpressibleDensifyFill>;
} = {
  from: expressibleDataTableSchema,
  // A plain `oneOf`, matching how the structured query admits an expression in
  // this position: nothing an expression can be is also a valid predicate
  // (`QueryFragmentObject` requires `sql`), so a fresh position still completes
  // both branches.
  where: ts.oneOf([
    ts.lazy(() => queryWhereExpressionSchema) as Definition<QueryWhereExpression>,
    ts.lazy(() => expressionSchema),
  ]),
  order_by: queryOrderByClauseSchema,
  limit: queryLimitClauseSchema,
  fill: expressibleDensifyFillSchema,
};

const plotMarkChangesFields: {
  changes: Definition<PlotChangesInput>;
} = {
  changes: plotChangesInputSchema,
};

const plotMarkChangesSchema = ts.exact<PlotMarkChanges>()(
  blocksDocument.def('PlotMarkChanges', ts.object(plotMarkChangesFields)),
);

/**
 * Whole-plot rendering options. Authored only where the whole plot is defined —
 * a single top-level mark, a `multi`, or a `calendar` — never on a `multi`
 * layer, which is just one series in a shared coordinate system.
 */
export interface PlotOptions {
  /**
   * Render the plot as a sparkline (e.g. inside a `@block/stat`). Compact mode
   * draws a baseline and horizontal grid lines without tick marks, tick labels,
   * or axis titles. It also lowers the query resolution.
   */
  compact?: boolean;
  /**
   * Lock the ratio between one x-unit and one y-unit, letting the chart derive
   * its height from its width instead of filling the container. `1` renders a
   * band×band grid (e.g. a `cell` calendar) as square cells.
   */
  aspect_ratio?: number;
  /**
   * Fixed width of the plot's box, as a column count such as `'35c'`. Omit to
   * fill the container.
   */
  content_width?: Columns;
}

export const plotOptionsFields: {
  compact: Schema<boolean>;
  aspect_ratio: Schema<number>;
  content_width: Schema<Columns>;
} = {
  compact: ts.boolean(),
  aspect_ratio: ts.number(),
  content_width: columnsSchema,
};

/**
 * Every channel key, in SELECT / GROUP BY order — the single source the query
 * builder ({@link CHANNEL_KEYS}) and the constant-channel schema both derive
 * from. Excludes non-column keys (`label` is a literal series label; `curve`
 * is a scalar style option).
 */
export const PLOT2_CHANNEL_KEYS = [
  'x',
  'y',
  'x1',
  'x2',
  'y1',
  'y2',
  'fx',
  'fy',
  'color',
  'z',
  'opacity',
  'fill_opacity',
  'stroke_width',
  'size',
  'symbol',
  'rotate',
] as const;

type PlotChannelKey = ValuesType<typeof PLOT2_CHANNEL_KEYS>;

/** A channel value (or list of values) that is a constant rather than a column reference. */
const plotConstantChannelSchema: Schema<ChannelConstant | ChannelConstant[]> = ts.oneOf([
  channelConstantSchema,
  ts.array(channelConstantSchema),
]);

/**
 * Matches a mark whose every channel is a constant. `properties` constrains only
 * the channels that are present (leaving `from` / `where` / … and any
 * non-channel key free), so it succeeds exactly when no channel is a column.
 * `color` additionally accepts a semantic chart colour (`{ palette }`), which
 * is a constant too. Negated by {@link markFromRequirement}.
 */
const plotAllChannelsConstantSchema = ts.object({
  ...(Object.fromEntries(
    PLOT2_CHANNEL_KEYS.map((key) => [key, plotConstantChannelSchema]),
  ) as Record<PlotChannelKey, Schema<ChannelConstant | ChannelConstant[]>>),
});

/**
 * Requires `from` unless every channel is a constant — a fixed threshold
 * (`y: 100`) or reference point (`dot: { x: 1, y: 2 }`) reads no data. The
 * condition negates {@link plotAllChannelsConstantSchema}; keeping the channel
 * check under `not` stops its property annotations from leaking into the mark's
 * `unevaluatedProperties: false`, so an invalid channel on a specific mark is
 * still rejected even when the rest are constant.
 */
const markFromRequirement: Schema<unknown> = ts.ifThenElse(
  ts.object({}, { not: plotAllChannelsConstantSchema }),
  ts.raw<unknown>({ type: 'object', properties: {}, required: ['from'] }),
  ts.object({}),
);

/**
 * Applies {@link markFromRequirement} to a tagged mark's inner channels —
 * whatever the tag (`{ line_y: … }`, `{ bar_y: … }`, …). The block-input schema
 * layers it over its whole tagged union; `multi` layers it onto each of its
 * marks only when the plot supplies no shared `from`. So a mark with a column
 * channel must always resolve a `from` — its own, or the shared one it inherits.
 *
 * Layering it over the union rather than per-mark is safe because it keys off
 * channels: a `multi` body has none, so the requirement resolves to its `else`
 * branch and imposes nothing.
 *
 * Typed `Schema<unknown>` (it's a pure constraint, carrying no value type) so
 * the `allOf` / `oneOf` it joins resolve to their other half, letting those
 * composed schemas keep `ts.exact`.
 */
export const markChannelsRequireFrom = ts.object(
  {},
  { additionalProperties: markFromRequirement },
) as Schema<unknown>;

const plotMarkDataSchema = ts.exact<PlotMarkData>()(
  blocksDocument.def('PlotMarkData', ts.object(plotMarkDataFields)),
);

const plotOptionsSchema = ts.exact<PlotOptions>()(
  blocksDocument.def('PlotOptions', ts.object(plotOptionsFields)),
);

/**
 * A mark's colour channel. Named palettes live on the colour *scale* — this
 * only ever picks the value that determines the colour, or states a constant.
 */
type PlotColorChannel = ExpressibleChannelSpec;

const plotColorChannelSchema = ts.exact<PlotColorChannel>()(
  blocksDocument.def('PlotColorChannel', expressibleChannelSpecSchema),
);

interface PlotMarkStyle {
  /** Routes to fill (filled marks) or stroke (line/rule). */
  color?: PlotColorChannel;
  opacity?: ExpressibleChannelSpec;
  fill_opacity?: ExpressibleChannelSpec;
  stroke_width?: ExpressibleChannelSpec;
  /** A scalar dash pattern for lines/rules, e.g. '6 3' (not a per-row channel). */
  stroke_dasharray?: string;
}

const plotMarkStyleSchema = ts.exact<PlotMarkStyle>()(
  blocksDocument.def(
    'PlotMarkStyle',
    ts.object({
      color: plotColorChannelSchema,
      opacity: expressibleChannelSpecSchema,
      fill_opacity: expressibleChannelSpecSchema,
      stroke_width: expressibleChannelSpecSchema,
      stroke_dasharray: ts.string(),
    }),
  ),
);

/**
 * Styling only the rect-family marks (`bar_y` / `bar_x` / `cell` / `rect`)
 * support. Kept off {@link PlotMarkStyle} so a line / dot / rule can't author a
 * corner radius or inset that would be a no-op (or, for `rx` on a dot, wrong).
 */
interface PlotRectStyle {
  /** Corner radius in px (→ Plot `rx`). */
  border_radius?: number;
  /** Inset each rect in px on every side — a gutter between cells. */
  inset?: number;
}

const plotRectStyleSchema = ts.exact<PlotRectStyle>()(
  blocksDocument.def(
    'PlotRectStyle',
    ts.object({ border_radius: ts.number(), inset: ts.number() }),
  ),
);

interface PlotMarkSeries {
  /** Split rows into separate series (one line/area per value). */
  z?: ExpressibleChannelSpec;
  /**
   * A single series label, or — parallel to a value list — one label per
   * series (`y: ['avg(d)', 'p95(d)'], label: ['avg', 'p95']`). The series names
   * drive the colour legend; omit to fall back to the expression text.
   *
   * Expressible as a whole, not just per item, because the channel beside it is:
   * a folded channel that follows a control changes *how many* series there
   * are, so the labels have to come from the same choice.
   */
  label?: ExpressibleSeriesLabel;
}

/** @see {@link PlotMarkSeries.label} */
type ExpressibleSeriesLabel = Expressible<string | Array<ExpressibleString>>;

// As with `ExpressiblePlotChannel`, `ts.exact` can't match the nested
// `Expressible` through the array, so the annotation pins it structurally.
const expressibleSeriesLabelSchema: Definition<ExpressibleSeriesLabel> = asExpressibleSchema(
  'ExpressibleSeriesLabel',
  ts.oneOf([ts.string(), ts.array(expressibleStringSchema)]),
) as Definition<ExpressibleSeriesLabel>;

const plotMarkSeriesSchema = ts.exact<PlotMarkSeries>()(
  blocksDocument.def(
    'PlotMarkSeries',
    ts.object({
      z: expressibleChannelSpecSchema,
      label: expressibleSeriesLabelSchema,
    }),
  ),
);

/**
 * Facet channels — split the frame into one subplot per value, every other scale
 * shared so the facets stay comparable. On a bar this is what puts bars side by
 * side: `fx` holds the group (a time bucket, a category) and `x` the series
 * within it; with many groups the same channel gives small multiples instead.
 * On a path (`line_y` / `area_y`) `fy` stacks one small multiple per value over
 * a shared x axis. Bars and paths only — the other marks have no faceted form.
 */
interface PlotMarkFacet {
  fx?: ExpressibleChannelSpec;
  fy?: ExpressibleChannelSpec;
}

const plotMarkFacetSchema = ts.exact<PlotMarkFacet>()(
  blocksDocument.def(
    'PlotMarkFacet',
    ts.object({ fx: expressibleChannelSpecSchema, fy: expressibleChannelSpecSchema }),
  ),
);

/** Mark-specific channels, shared between the scaleless and with-scales forms. */
const pathYOwnSchema = ts.object(
  { y: plotChannelSchema, x: expressibleChannelSpecSchema, curve: plotCurveSchema },
  { required: ['y'] },
);
const barYOwnSchema = ts.object(
  { y: plotChannelSchema, x: expressibleChannelSpecSchema },
  { required: ['y'] },
);

const barXOwnSchema = ts.object(
  { x: plotChannelSchema, y: expressibleChannelSpecSchema },
  { required: ['x'] },
);

const ruleYOwnSchema = ts.object(
  { y: plotChannelSchema, label: expressibleStringSchema },
  { required: ['y'] },
);

const ruleXOwnSchema = ts.object(
  { x: plotChannelSchema, label: expressibleStringSchema },
  { required: ['x'] },
);

const dotOwnSchema = ts.object(
  {
    x: expressibleChannelSpecSchema,
    y: expressibleChannelSpecSchema,
    size: expressibleChannelSpecSchema,
    symbol: expressibleChannelSpecSchema,
    rotate: expressibleChannelSpecSchema,
  },
  { required: ['x', 'y'] },
);
// x and y are both optional: a 1-D heatmap binds only one axis + `color`.
const cellOwnSchema = ts.object({
  x: expressibleChannelSpecSchema,
  y: expressibleChannelSpecSchema,
});
// A rectangle spans explicit edges on both continuous axes (a 2-D binned
// heatmap), or a single `x`/`y` that a scale `interval` widens to a bucket.
const rectOwnSchema = ts.object({
  x1: expressibleChannelSpecSchema,
  x2: expressibleChannelSpecSchema,
  y1: expressibleChannelSpecSchema,
  y2: expressibleChannelSpecSchema,
  x: expressibleChannelSpecSchema,
  y: expressibleChannelSpecSchema,
});

/** Channel interfaces — the value each mark wrapper carries, per variant. */
interface PlotPathYChannels
  extends PlotMarkData, PlotMarkChanges, PlotMarkStyle, PlotMarkSeries, PlotMarkFacet {
  y: ExpressiblePlotChannel;
  x?: ExpressibleChannelSpec;
  curve?: PlotCurve;
}
interface PlotBarYChannels
  extends
    PlotMarkData,
    PlotMarkChanges,
    PlotMarkStyle,
    PlotMarkSeries,
    PlotRectStyle,
    PlotMarkFacet {
  y: ExpressiblePlotChannel;
  x?: ExpressibleChannelSpec;
}
interface PlotBarXChannels
  extends PlotMarkData, PlotMarkStyle, PlotMarkSeries, PlotRectStyle, PlotMarkFacet {
  x: ExpressiblePlotChannel;
  y?: ExpressibleChannelSpec;
}
interface PlotRuleYChannels extends PlotMarkData, PlotMarkStyle {
  y: ExpressiblePlotChannel;
  label?: ExpressibleString;
}
interface PlotRuleXChannels extends PlotMarkData, PlotMarkStyle {
  x: ExpressiblePlotChannel;
  label?: ExpressibleString;
}
interface PlotDotChannels extends PlotMarkData, PlotMarkStyle, PlotMarkSeries {
  x: ExpressibleChannelSpec;
  y: ExpressibleChannelSpec;
  size?: ExpressibleChannelSpec;
  symbol?: ExpressibleChannelSpec;
  rotate?: ExpressibleChannelSpec;
}
interface PlotCellChannels extends PlotMarkData, PlotMarkStyle, PlotRectStyle {
  x?: ExpressibleChannelSpec;
  y?: ExpressibleChannelSpec;
}
interface PlotRectChannels extends PlotMarkData, PlotMarkStyle, PlotRectStyle {
  x1?: ExpressibleChannelSpec;
  x2?: ExpressibleChannelSpec;
  y1?: ExpressibleChannelSpec;
  y2?: ExpressibleChannelSpec;
  /** A single position (widened to a bucket by the scale `interval`) instead of x1/x2. */
  x?: ExpressibleChannelSpec;
  y?: ExpressibleChannelSpec;
}

const plotLineYMarkSchema = blocksDocument.def(
  'PlotLineYMark',
  ts.object(
    {
      line_y: ts.allOf(
        [
          plotMarkDataSchema,
          plotMarkChangesSchema,
          plotOptionsSchema,
          plotAnnotationsSchema,
          plotMarkStyleSchema,
          plotMarkSeriesSchema,
          plotMarkFacetSchema,
          pathYOwnSchema,
          vizPropsSchema,
          ts.object(
            { scales: ts.lazy(() => plotPathYScalesSchema), empty: ts.lazy(() => vizEmptySchema) },
            {},
          ),
        ],
        { unevaluatedProperties: false },
      ),
    },
    { required: ['line_y'], additionalProperties: false },
  ),
);
const plotAreaYMarkSchema = blocksDocument.def(
  'PlotAreaYMark',
  ts.object(
    {
      area_y: ts.allOf(
        [
          plotMarkDataSchema,
          plotMarkChangesSchema,
          plotOptionsSchema,
          plotAnnotationsSchema,
          plotMarkStyleSchema,
          plotMarkSeriesSchema,
          plotMarkFacetSchema,
          pathYOwnSchema,
          vizPropsSchema,
          ts.object(
            { scales: ts.lazy(() => plotPathYScalesSchema), empty: ts.lazy(() => vizEmptySchema) },
            {},
          ),
        ],
        { unevaluatedProperties: false },
      ),
    },
    { required: ['area_y'], additionalProperties: false },
  ),
);
const plotBarYMarkSchema = blocksDocument.def(
  'PlotBarYMark',
  ts.object(
    {
      bar_y: ts.allOf(
        [
          plotMarkDataSchema,
          plotMarkChangesSchema,
          plotOptionsSchema,
          plotAnnotationsSchema,
          plotMarkStyleSchema,
          plotRectStyleSchema,
          plotMarkSeriesSchema,
          plotMarkFacetSchema,
          barYOwnSchema,
          vizPropsSchema,
          ts.object(
            {
              scales: ts.lazy(() => plotMagnitudeYScalesSchema),
              empty: ts.lazy(() => vizEmptySchema),
            },
            {},
          ),
        ],
        { unevaluatedProperties: false },
      ),
    },
    { required: ['bar_y'], additionalProperties: false },
  ),
);
const plotBarXMarkSchema = blocksDocument.def(
  'PlotBarXMark',
  ts.object(
    {
      bar_x: ts.allOf(
        [
          plotMarkDataSchema,
          plotOptionsSchema,
          plotAnnotationsSchema,
          plotMarkStyleSchema,
          plotRectStyleSchema,
          plotMarkSeriesSchema,
          plotMarkFacetSchema,
          barXOwnSchema,
          vizPropsSchema,
          ts.object(
            {
              scales: ts.lazy(() => plotMagnitudeXScalesSchema),
              empty: ts.lazy(() => vizEmptySchema),
            },
            {},
          ),
        ],
        { unevaluatedProperties: false },
      ),
    },
    { required: ['bar_x'], additionalProperties: false },
  ),
);
const plotRuleYMarkSchema = blocksDocument.def(
  'PlotRuleYMark',
  ts.object(
    {
      rule_y: ts.allOf(
        [
          plotMarkDataSchema,
          plotOptionsSchema,
          plotAnnotationsSchema,
          plotMarkStyleSchema,
          ruleYOwnSchema,
          vizPropsSchema,
          ts.object(
            {
              scales: ts.lazy(() => plotContinuousXYScalesSchema),
              empty: ts.lazy(() => vizEmptySchema),
            },
            {},
          ),
        ],
        { unevaluatedProperties: false },
      ),
    },
    { required: ['rule_y'], additionalProperties: false },
  ),
);
const plotRuleXMarkSchema = blocksDocument.def(
  'PlotRuleXMark',
  ts.object(
    {
      rule_x: ts.allOf(
        [
          plotMarkDataSchema,
          plotOptionsSchema,
          plotAnnotationsSchema,
          plotMarkStyleSchema,
          ruleXOwnSchema,
          vizPropsSchema,
          ts.object(
            {
              scales: ts.lazy(() => plotContinuousXYScalesSchema),
              empty: ts.lazy(() => vizEmptySchema),
            },
            {},
          ),
        ],
        { unevaluatedProperties: false },
      ),
    },
    { required: ['rule_x'], additionalProperties: false },
  ),
);
const plotDotMarkSchema = blocksDocument.def(
  'PlotDotMark',
  ts.object(
    {
      dot: ts.allOf(
        [
          plotMarkDataSchema,
          plotOptionsSchema,
          plotAnnotationsSchema,
          plotMarkStyleSchema,
          plotMarkSeriesSchema,
          dotOwnSchema,
          vizPropsSchema,
          ts.object(
            {
              // A dot's radius is a channel, so it binds the same scales as the XY marks.
              scales: ts.lazy(() => plotContinuousXYScalesSchema),
              empty: ts.lazy(() => vizEmptySchema),
            },
            {},
          ),
        ],
        { unevaluatedProperties: false },
      ),
    },
    { required: ['dot'], additionalProperties: false },
  ),
);
const plotCellMarkSchema = blocksDocument.def(
  'PlotCellMark',
  ts.object(
    {
      cell: ts.allOf(
        [
          plotMarkDataSchema,
          plotOptionsSchema,
          plotAnnotationsSchema,
          plotMarkStyleSchema,
          plotRectStyleSchema,
          cellOwnSchema,
          vizPropsSchema,
          ts.object(
            { scales: ts.lazy(() => plotMatrixScalesSchema), empty: ts.lazy(() => vizEmptySchema) },
            {},
          ),
        ],
        { unevaluatedProperties: false },
      ),
    },
    { required: ['cell'], additionalProperties: false },
  ),
);

const plotRectMarkSchema = blocksDocument.def(
  'PlotRectMark',
  ts.object(
    {
      rect: ts.allOf(
        [
          plotMarkDataSchema,
          plotOptionsSchema,
          plotAnnotationsSchema,
          plotMarkStyleSchema,
          plotRectStyleSchema,
          rectOwnSchema,
          vizPropsSchema,
          ts.object(
            {
              scales: ts.lazy(() => plotContinuousXYScalesSchema),
              empty: ts.lazy(() => vizEmptySchema),
            },
            {},
          ),
        ],
        { unevaluatedProperties: false },
      ),
    },
    { required: ['rect'], additionalProperties: false },
  ),
);

/**
 * Grid layout for the `calendar` mark: `week` is the contribution calendar
 * (week columns × weekday rows, one cell per day); `day` is the punch card
 * (weekday columns × hour-of-day rows, one cell per hour).
 */
type PlotCalendarInterval = 'week' | 'day';

/**
 * Channels for the `calendar` mark — authored sugar that expands to a `cell`
 * heatmap over date buckets (see `plot_normalize_input`). `color` is the measure;
 * `x` / `y` are the already-bucketed column and row (both required), slotted in
 * as-is; `interval` picks the grid shape.
 */
interface PlotCalendarChannels extends PlotMarkData, PlotMarkStyle, PlotOptions {
  /** Column and row buckets, both required — supply the two axes the grid needs. */
  x: ExpressibleChannelSpec;
  y: ExpressibleChannelSpec;
  interval?: PlotCalendarInterval;
  /** Gutter between cells in px (uniform on both axes, whatever the cell shape). Defaults to 2. */
  cell_gap?: number;
}

export type PlotCalendarMark = {
  calendar: PlotCalendarChannels &
    VizProps & {
      scales?: PlotMatrixScales;
      /** Authored empty state, replacing the default "No data". See {@link VizEmpty}. */
      empty?: VizEmpty;
    };
};

const calendarOwnSchema = ts.object(
  {
    x: expressibleChannelSpecSchema,
    y: expressibleChannelSpecSchema,
    interval: ts.string(['week', 'day']),
    cell_gap: ts.number(),
  },
  { required: ['x', 'y'] },
);

export const plotCalendarMarkSchema = blocksDocument.def(
  'PlotCalendarMark',
  ts.object(
    {
      calendar: ts.allOf(
        [
          plotMarkDataSchema,
          plotOptionsSchema,
          plotMarkStyleSchema,
          calendarOwnSchema,
          vizPropsSchema,
          ts.object(
            { scales: ts.lazy(() => plotMatrixScalesSchema), empty: ts.lazy(() => vizEmptySchema) },
            {},
          ),
        ],
        { unevaluatedProperties: false },
      ),
    },
    { required: ['calendar'], additionalProperties: false },
  ),
);

export type PlotMarkType = Keys<PlotMark>;

/**
 * The value carried under a single mark's tag: its channels, its own `scales`,
 * and the panel props (the card wrapping the plot) — since the mark wrapper
 * doubles as the block input.
 */
type SingleMark<Channels, Scales> = Channels &
  PlotOptions &
  VizProps &
  PlotAnnotationsField & {
    scales?: Scales;
    /** Authored empty state, replacing the default "No data". See {@link VizEmpty}. */
    empty?: VizEmpty;
  };

/** A single-mark plot — exactly one tagged {@link SingleMark}. */
export type PlotMark =
  | { line_y: SingleMark<PlotPathYChannels, PlotPathYScales> }
  | { area_y: SingleMark<PlotPathYChannels, PlotPathYScales> }
  | { bar_y: SingleMark<PlotBarYChannels, PlotMagnitudeYScales> }
  | { bar_x: SingleMark<PlotBarXChannels, PlotMagnitudeXScales> }
  | { rule_y: SingleMark<PlotRuleYChannels, PlotContinuousXYScales> }
  | { rule_x: SingleMark<PlotRuleXChannels, PlotContinuousXYScales> }
  | { dot: SingleMark<PlotDotChannels, PlotContinuousXYScales> }
  | { cell: SingleMark<PlotCellChannels, PlotMatrixScales> }
  | { rect: SingleMark<PlotRectChannels, PlotContinuousXYScales> };

/**
 * The single-mark wrappers as `ts.taggedUnion` branches. Exported as the branch
 * list rather than a ready-made union so the block input can build one flat
 * tagged union over marks + `calendar` + `multi` — a nested union would force
 * the outer schema back to a `oneOf`, whose per-branch diagnostics are what the
 * tagged union exists to avoid.
 */
export const plotMarkVariantSchemas = [
  plotLineYMarkSchema,
  plotAreaYMarkSchema,
  plotBarYMarkSchema,
  plotBarXMarkSchema,
  plotRuleYMarkSchema,
  plotRuleXMarkSchema,
  plotDotMarkSchema,
  plotCellMarkSchema,
  plotRectMarkSchema,
];

const plotScalelessLineYMarkSchema = blocksDocument.def(
  'PlotScalelessLineYMark',
  ts.object(
    {
      line_y: ts.allOf(
        [
          plotMarkDataSchema,
          plotMarkChangesSchema,
          plotMarkStyleSchema,
          plotMarkSeriesSchema,
          plotMarkFacetSchema,
          pathYOwnSchema,
        ],
        {
          unevaluatedProperties: false,
        },
      ),
    },
    { required: ['line_y'], additionalProperties: false },
  ),
);
const plotScalelessAreaYMarkSchema = blocksDocument.def(
  'PlotScalelessAreaYMark',
  ts.object(
    {
      area_y: ts.allOf(
        [
          plotMarkDataSchema,
          plotMarkChangesSchema,
          plotMarkStyleSchema,
          plotMarkSeriesSchema,
          plotMarkFacetSchema,
          pathYOwnSchema,
        ],
        {
          unevaluatedProperties: false,
        },
      ),
    },
    { required: ['area_y'], additionalProperties: false },
  ),
);
const plotScalelessBarYMarkSchema = blocksDocument.def(
  'PlotScalelessBarYMark',
  ts.object(
    {
      bar_y: ts.allOf(
        [
          plotMarkDataSchema,
          plotMarkChangesSchema,
          plotMarkStyleSchema,
          plotRectStyleSchema,
          plotMarkSeriesSchema,
          plotMarkFacetSchema,
          barYOwnSchema,
        ],
        {
          unevaluatedProperties: false,
        },
      ),
    },
    { required: ['bar_y'], additionalProperties: false },
  ),
);
const plotScalelessBarXMarkSchema = blocksDocument.def(
  'PlotScalelessBarXMark',
  ts.object(
    {
      bar_x: ts.allOf(
        [
          plotMarkDataSchema,
          plotMarkStyleSchema,
          plotRectStyleSchema,
          plotMarkSeriesSchema,
          plotMarkFacetSchema,
          barXOwnSchema,
        ],
        {
          unevaluatedProperties: false,
        },
      ),
    },
    { required: ['bar_x'], additionalProperties: false },
  ),
);
const plotScalelessRuleYMarkSchema = blocksDocument.def(
  'PlotScalelessRuleYMark',
  ts.object(
    {
      rule_y: ts.allOf([plotMarkDataSchema, plotMarkStyleSchema, ruleYOwnSchema], {
        unevaluatedProperties: false,
      }),
    },
    { required: ['rule_y'], additionalProperties: false },
  ),
);
const plotScalelessRuleXMarkSchema = blocksDocument.def(
  'PlotScalelessRuleXMark',
  ts.object(
    {
      rule_x: ts.allOf([plotMarkDataSchema, plotMarkStyleSchema, ruleXOwnSchema], {
        unevaluatedProperties: false,
      }),
    },
    { required: ['rule_x'], additionalProperties: false },
  ),
);
const plotScalelessDotMarkSchema = blocksDocument.def(
  'PlotScalelessDotMark',
  ts.object(
    {
      dot: ts.allOf([plotMarkDataSchema, plotMarkStyleSchema, plotMarkSeriesSchema, dotOwnSchema], {
        unevaluatedProperties: false,
      }),
    },
    { required: ['dot'], additionalProperties: false },
  ),
);
const plotScalelessCellMarkSchema = blocksDocument.def(
  'PlotScalelessCellMark',
  ts.object(
    {
      cell: ts.allOf(
        [plotMarkDataSchema, plotMarkStyleSchema, plotRectStyleSchema, cellOwnSchema],
        {
          unevaluatedProperties: false,
        },
      ),
    },
    { required: ['cell'], additionalProperties: false },
  ),
);
const plotScalelessRectMarkSchema = blocksDocument.def(
  'PlotScalelessRectMark',
  ts.object(
    {
      rect: ts.allOf(
        [plotMarkDataSchema, plotMarkStyleSchema, plotRectStyleSchema, rectOwnSchema],
        {
          unevaluatedProperties: false,
        },
      ),
    },
    { required: ['rect'], additionalProperties: false },
  ),
);
export type PlotScalelessMark =
  | { line_y: PlotPathYChannels }
  | { area_y: PlotPathYChannels }
  | { bar_y: PlotBarYChannels }
  | { bar_x: PlotBarXChannels }
  | { rule_y: PlotRuleYChannels }
  | { rule_x: PlotRuleXChannels }
  | { dot: PlotDotChannels }
  | { cell: PlotCellChannels }
  | { rect: PlotRectChannels };

/**
 * A mark's channels as the query builder and the lowering read them: every
 * expressible position already substituted for the literal it resolved to.
 * `where` is the exception — it stays authored, because it travels into the
 * structured query the builder emits and is resolved there.
 *
 * Flat rather than per-variant, because both consumers read channels
 * structurally over a superset (`buildMarkQuery` needs every key to classify
 * measures vs dimensions; `lowerPlotMark` needs every key to bind element
 * channels) — the per-variant precision that decides which channels a mark
 * *may* carry is enforced by the schema, before any of this runs.
 */
export interface ResolvedMarkChannels extends PlotMarkData, PlotRectStyle {
  /** Resolved to the literal densify takes; the authored form is expressible. */
  fill?: DensifyFillValue;
  x?: PlotChannel;
  y?: PlotChannel;
  x1?: ChannelSpec;
  x2?: ChannelSpec;
  y1?: ChannelSpec;
  y2?: ChannelSpec;
  fx?: ChannelSpec;
  fy?: ChannelSpec;
  color?: ChannelSpec;
  z?: ChannelSpec;
  opacity?: ChannelSpec;
  fill_opacity?: ChannelSpec;
  stroke_width?: ChannelSpec;
  size?: ChannelSpec;
  symbol?: ChannelSpec;
  rotate?: ChannelSpec;
  label?: string | string[];
  curve?: PlotCurve;
  stroke_dasharray?: string;
}

/**
 * A {@link PlotScalelessMark} whose channels have been resolved — what
 * `useResolvedMarks` produces and what everything downstream of it takes. The
 * two are distinct types so an authored expression cannot reach a consumer that
 * would have to compile it to SQL; the compiler enumerates the call sites.
 */
export type ResolvedPlotScalelessMark = {
  [K in PlotMarkType]: { [P in K]: ResolvedMarkChannels };
}[PlotMarkType];

export const plotScalelessMarkSchema = ts.exact<PlotScalelessMark>()(
  blocksDocument.def(
    'PlotScalelessMark',
    ts.taggedUnion([
      plotScalelessLineYMarkSchema,
      plotScalelessAreaYMarkSchema,
      plotScalelessBarYMarkSchema,
      plotScalelessBarXMarkSchema,
      plotScalelessRuleYMarkSchema,
      plotScalelessRuleXMarkSchema,
      plotScalelessDotMarkSchema,
      plotScalelessCellMarkSchema,
      plotScalelessRectMarkSchema,
    ]),
  ),
);
