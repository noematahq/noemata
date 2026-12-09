import { queryTableExpressionTextSchema } from '@noemata/sql/structured_query.ts';
import { queryColumnIdentifierTextSchema } from '@noemata/sql/query_fragment.ts';
import { ts, type Definition } from '@noemata/tinyschema';
import type { TimeUnit } from '@noemata/std/timerange/timerange_types.ts';
import { TIME_UNIT_MS } from '@noemata/std/timerange/timerange_utils.ts';
import type { Format } from '@noemata/format/format.ts';
import type {
  ExpressibleBoolean,
  ExpressibleDomain,
  ExpressibleFormat,
  ExpressibleString,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import {
  expressibleBooleanSchema,
  expressibleDomainSchema,
  expressibleFormatSchema,
  expressibleStringSchema,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import type { Rows } from '../constants.ts';
import { rowsSchema } from '../constants.ts';
import {
  plotScaleColorOptionsSchema,
  type PlotColorScheme,
  type PlotScaleColorOptions,
} from './plot_color_scale.ts';

export type PlotScaleType =
  | 'linear'
  | 'utc'
  | 'time'
  | 'log'
  | 'symlog'
  | 'band'
  | 'point'
  | 'ordinal'
  | 'categorical'
  | 'sqrt'
  // Binned colour families (lowered from an authored `color.type`) — `threshold`
  // reads its `domain` boundaries, `quantize` / `quantile` derive `n` buckets
  // from the data. Only meaningful on the colour scale.
  | 'threshold'
  | 'quantize'
  | 'quantile';

export const plotScaleTypeSchema = ts.exact<PlotScaleType>()(
  blocksDocument.def(
    'PlotScaleType',
    ts.oneOf([
      ts.string('linear'),
      ts.string('utc'),
      ts.string('time'),
      ts.string('log'),
      ts.string('symlog'),
      ts.string('band'),
      ts.string('point'),
      ts.string('ordinal'),
      ts.string('categorical'),
      ts.string('sqrt'),
      ts.string('threshold'),
      ts.string('quantize'),
      ts.string('quantile'),
    ]),
  ),
);

/**
 * Whether a scale type represents time. The canonical answer to "is this axis
 * temporal" — `inferScaleDefaultsFromMarks` maps temporal data to `utc`, and a
 * user may set `time` explicitly. Accepts a plain string so callers can pass a
 * materialized Plot scale's `type` directly.
 */
export function isTemporalScaleType(type: string | null | undefined): boolean {
  return type === 'utc' || type === 'time';
}

/**
 * Whether a scale type places values on a continuous *magnitude* line — the
 * axes for which a numeric domain is meaningful. Excludes the band/point
 * families (discrete slots) and the temporal ones (instants, whose domain is a
 * window, not a magnitude).
 */
export function isQuantitativeScaleType(type: string | null | undefined): boolean {
  return type === 'linear' || type === 'log' || type === 'symlog' || type === 'sqrt';
}

type PlotLegend = 'ramp' | 'swatches' | boolean;

/** Where an axis is drawn — `false` hides it; a string anchors it to a side. */
type PlotAxisAnchor = boolean | 'top' | 'bottom' | 'left' | 'right' | 'both';

const plotAxisAnchorSchema = ts.exact<PlotAxisAnchor>()(
  ts.oneOf([ts.boolean(), ts.string(['top', 'bottom', 'left', 'right', 'both'])]),
);

/**
 * Which side of a bar's value end a bars-anchored label prefers, when both
 * sides are possible. The preference gives way when the text doesn't fit there
 * — `'prefer_outside'` moves a label onto the bar once it would run past the
 * frame, and `'prefer_inside'` moves it out once it is wider than its own bar —
 * so a label is only ever missing the room it asked for, never both.
 */
export type PlotBarLabelPlacement = 'prefer_inside' | 'prefer_outside';

const plotBarLabelPlacementSchema = ts.exact<PlotBarLabelPlacement>()(
  ts.string(['prefer_inside', 'prefer_outside']),
);

/**
 * An axis that may instead be anchored to the bars standing on it: each band's
 * tick label is drawn on its own bar — at the bar's value end, on which side
 * decided by the placement — and no axis is drawn at the frame's edge. `'bars'`
 * is the shorthand for the default placement.
 *
 * Horizontal bars only, so only a `bar_x`'s band axis carries this type — its
 * `y`, and a `multi`'s shared `y`. That is where the labels earn their place: a
 * `bar_x`'s categories are what would otherwise eat the left margin, while a
 * `bar_y` reads its bands along the bottom in room it already has, and a label
 * written across a narrow column would truncate more often than not. Whether
 * the marks really are horizontal bars is still the scale lowering's call — a
 * `bar_x` over time lowers to a rect, which has no bars to write on.
 */
export type PlotBarsAxisAnchor = PlotAxisAnchor | 'bars' | { bars: PlotBarLabelPlacement };

const plotBarsAxisAnchorSchema = ts.exact<PlotBarsAxisAnchor>()(
  ts.oneOf([
    ts.boolean(),
    ts.string(['top', 'bottom', 'left', 'right', 'both', 'bars']),
    ts.robject({ bars: plotBarLabelPlacementSchema }),
  ]),
);

/**
 * The placement a bars-anchored axis asks for, or `null` when it isn't anchored
 * to the bars at all — the single reading of the anchor's variant form.
 */
export function barsAxisPlacement(
  axis: PlotBarsAxisAnchor | undefined,
): PlotBarLabelPlacement | null {
  if (axis === 'bars') {
    return 'prefer_outside';
  }
  return typeof axis === 'object' && axis !== null ? axis.bars : null;
}

/** Bucket width that snaps a continuous scale to columns: ms number, or a named interval. */
export type PlotScaleInterval = number | string;

/**
 * The {@link TimeUnit} each fixed-width interval keyword denotes, singular as
 * Plot writes it. `month` and `year` are absent: their width varies by which
 * one it is, so there is no number that squares a cell against them.
 */
const FIXED_WIDTH_INTERVALS: Record<string, TimeUnit> = {
  millisecond: 'milliseconds',
  second: 'seconds',
  minute: 'minutes',
  hour: 'hours',
  day: 'days',
  week: 'weeks',
};

/**
 * A scale `interval`'s width in milliseconds, for the render layer's own
 * layout arithmetic (squaring a cell against a temporal axis). `undefined` for
 * a calendar-variable keyword (`month`, `year`) and for anything else Plot
 * accepts but {@link FIXED_WIDTH_INTERVALS} does not name — the caller then
 * has no width and leaves the layout alone.
 */
export function plotScaleIntervalWidthMs(
  interval: PlotScaleInterval | undefined,
): number | undefined {
  if (typeof interval === 'number') {
    return interval;
  }
  const unit = interval === undefined ? undefined : FIXED_WIDTH_INTERVALS[interval];
  return unit ? TIME_UNIT_MS[unit] : undefined;
}

const plotScaleIntervalSchema = ts.oneOf([ts.number(), ts.string()]);

/** Which ticks an axis draws: a count, a named interval, or explicit values. */
type PlotTicks = number | string | (number | string)[];

const plotTicksSchema = ts.oneOf([
  ts.number(),
  ts.string(),
  ts.array(ts.oneOf([ts.number(), ts.string()])),
]);

/**
 * The resolved, generic scale options a lowered `@element/plot` scale carries —
 * one flat shape for every scale kind (x / y / color / opacity / r), the union
 * of everything the render layer might forward to `Plot.plot()`. Authored plot
 * scales use the narrower per-shape types ({@link PlotScaleXYOptions},
 * {@link PlotScaleColorOptions}, …); this is what they lower to.
 */
export interface LoweredPlotScaleOptions {
  label?: string;
  type?: PlotScaleType;
  domain?: (number | string)[];
  /** Which ticks to draw. */
  ticks?: PlotTicks;
  /** Snap a continuous scale to fixed-width buckets (e.g. `'week'`), also used to square cells. */
  interval?: PlotScaleInterval;
  /** Explicit output values (e.g. concrete colours for a categorical colour scale), zipped with `domain`. */
  range?: (number | string)[];
  /** Bucket count for a `quantize` / `quantile` colour scale. */
  n?: number;
  scheme?: PlotColorScheme;
  /** Output for null/undefined (or out-of-domain ordinal) inputs; without it Plot drops those marks. */
  unknown?: string;
  legend?: PlotLegend;
  /** Force the value axis to include zero. */
  zero?: boolean;
  /** Extend the domain to round values. */
  nice?: boolean;
  /** Format the axis as percentages. */
  percent?: boolean;
  /** Draw grid lines along the axis. */
  grid?: boolean;
  /** Reverse the scale's direction. */
  reverse?: boolean;
  /** Band-scale padding as a fraction of the step. */
  gap?: number;
  /**
   * Hidden when `false`; a string anchors it (`'top'` / `'right'` / …), and a
   * band axis may be anchored to its bars. Defaults to `true`.
   */
  axis?: PlotBarsAxisAnchor;
  /**
   * How the scale's values render as text: an axis's tick labels, and a colour
   * measure wherever it's read out (a heatmap tooltip) — the scale owns the
   * format because it owns what the numbers mean.
   */
  format?: Format;
}

/** Reserved options bag for a timerange brush (none yet — room for snap/minSpan). */
type BrushTimerangeOptions = Record<string, unknown>;

/**
 * Commit the dragged range as a range predicate on `field`, added to the
 * surrounding `FilterContext` (one live entry per axis — re-brushing replaces
 * it, and the filter bar can remove it).
 *
 * `field` is explicit because an axis rarely plots the column a filter can
 * name: a latency heatmap's y is a query-local `roundDown(DurationMs, …)`
 * bucket, so the predicate has to target `DurationMs` — the view column the
 * bucket was derived from.
 *
 * A **band** axis commits whole bands. Give the axis an explicit numeric
 * `domain` and its entries are read as bucket lower bounds, so the predicate
 * spans `[first selected, next edge above the last)` and the top band is
 * unbounded; without one the bands are plain values and the range is closed on
 * both ends. Non-numeric bands commit nothing (that's the future `categories`
 * `IN` variant).
 */
interface BrushFilterOptions {
  /** View column (or scalar binding) the predicate targets. */
  field: string;
  /**
   * Restrict the predicate to specific view tables, as `@block/field_filter`
   * does. Required in practice whenever `field` isn't a column on every table
   * in the view: unscoped, the predicate lands in each table's `WHERE`, so a
   * traces-only `DurationMs` fails to compile against a view that also carries
   * `logs`, and narrows a `disable_auto_scope` table that wants its data whole.
   */
  tables?: string[];
}

const brushFilterOptionsSchema = ts.exact<BrushFilterOptions>()(
  blocksDocument.def(
    'BrushFilterOptions',
    ts.object(
      { field: queryColumnIdentifierTextSchema, tables: ts.array(queryTableExpressionTextSchema) },
      { required: ['field'] },
    ),
  ),
);

/**
 * How a click-drag on this axis commits its selected range. An **external
 * variant** so new kinds slot in without touching the existing ones: today
 * `timerange` (commit the global window, dispatched by `@block/crosshair`) and
 * `filter` (a range predicate in the plot's nearest `FilterContext`). Planned
 * variants — `categories` (an `IN` filter over selected bands) and `bind`
 * (write named context bindings) — extend this union and the dispatch that
 * reads it. The axis only maps pixels → a data-space range; this says what
 * becomes of it.
 */
export type BrushOptions =
  | {
      /** Commit the dragged range to the global timerange. */
      timerange: BrushTimerangeOptions;
    }
  | {
      /** Commit the dragged range as a `FilterContext` range predicate. */
      filter: BrushFilterOptions;
    };

// `ts.object({})` infers as `{}` (a loose object), which `ts.exact` can't
// match against the union member — fall back to the `Definition<T>` annotation.
const brushOptionsSchema: Definition<BrushOptions> = blocksDocument.def(
  'BrushOptions',
  ts.oneOf([
    ts.robject({ timerange: ts.object({}) }),
    ts.robject({ filter: brushFilterOptionsSchema }),
  ]),
);

/**
 * Scale options for the `x` and `y` axes — {@link LoweredPlotScaleOptions}
 * (whose `format` drives the axis `tickFormat`) plus the brush, which only a
 * positional axis can carry: a drag selects along an axis.
 */
export interface PlotAxisScaleOptions extends LoweredPlotScaleOptions {
  /** Whether (and how) a click-drag on this axis commits a selection. */
  brush?: BrushOptions;
}

/**
 * A facet band as the element receives it: the axis options plus the row
 * height a `fy` stack sizes itself from ({@link PlotScaleFacetOptions.row_height}).
 */
export interface PlotFacetAxisScaleOptions extends PlotAxisScaleOptions {
  row_height?: Rows;
}

/** Positional (x / y) scales, split into continuous vs discrete shapes. */

export type PlotScaleContinuousType = 'linear' | 'log' | 'sqrt' | 'symlog' | 'utc' | 'time';
export type PlotScaleDiscreteType = 'band' | 'point';

/** Fields shared by both positional shapes. */
interface PlotScalePositionBase {
  /**
   * What the axis measures. Expressible, so a chart whose measure is chosen at
   * runtime names it: the label is also the row label a bar's tooltip falls back
   * to when the bar is coloured by its own band, where the category would only
   * repeat the header.
   */
  label?: ExpressibleString;
  reverse?: boolean;
  grid?: boolean;
  /** Which ticks to draw: a count, a named interval, or explicit values. */
  ticks?: PlotTicks;
}

const plotScalePositionBaseSchema = ts.exact<PlotScalePositionBase>()(
  blocksDocument.def(
    'PlotScalePositionBase',
    ts.object({
      label: expressibleStringSchema,
      reverse: ts.boolean(),
      grid: ts.boolean(),
      ticks: plotTicksSchema,
    }),
  ),
);

interface PlotScaleContinuousOptions extends PlotScalePositionBase {
  /** Hidden when `false`; a string anchors it to a side. */
  axis?: PlotAxisAnchor;
  type?: PlotScaleContinuousType;
  domain?: ExpressibleDomain;
  /** Snap to fixed-width buckets (e.g. `'week'`) — widens single-value rects and squares cells. */
  interval?: PlotScaleInterval;
  zero?: ExpressibleBoolean;
  nice?: boolean;
  percent?: boolean;
  format?: ExpressibleFormat;
  brush?: BrushOptions;
}

const plotScaleContinuousOptionsSchema = ts.exact<PlotScaleContinuousOptions>()(
  blocksDocument.def(
    'PlotScaleContinuousOptions',
    ts.allOf(
      [
        plotScalePositionBaseSchema,
        ts.object({
          axis: plotAxisAnchorSchema,
          type: ts.string(['linear', 'log', 'sqrt', 'symlog', 'utc', 'time']),
          domain: expressibleDomainSchema,
          interval: plotScaleIntervalSchema,
          zero: expressibleBooleanSchema,
          nice: ts.boolean(),
          percent: ts.boolean(),
          format: expressibleFormatSchema,
          brush: brushOptionsSchema,
        }),
      ],
      { unevaluatedProperties: false },
    ),
  ),
);

interface PlotScaleDiscreteOptions extends PlotScalePositionBase {
  /** Hidden when `false`; a string anchors it to a side. */
  axis?: PlotAxisAnchor;
  type?: PlotScaleDiscreteType;
  domain?: ExpressibleDomain;
  /** Spacing as a fraction of the step. */
  gap?: number;
  /** Tick-label format (e.g. coded/numeric category labels rendered as durations). */
  format?: ExpressibleFormat;
  /** Whether (and how) a click-drag over these bands commits a selection. */
  brush?: BrushOptions;
}

const plotScaleDiscreteOptionsSchema = ts.exact<PlotScaleDiscreteOptions>()(
  blocksDocument.def(
    'PlotScaleDiscreteOptions',
    ts.allOf(
      [
        plotScalePositionBaseSchema,
        ts.object({
          axis: plotAxisAnchorSchema,
          type: ts.string(['band', 'point']),
          domain: expressibleDomainSchema,
          gap: ts.number(),
          format: expressibleFormatSchema,
          brush: brushOptionsSchema,
        }),
      ],
      { unevaluatedProperties: false },
    ),
  ),
);

/**
 * Options for a facet (`fx` / `fy`) scale — the band that partitions the frame
 * into subplots, one per distinct value. Always a band, so it takes none of the
 * continuous knobs (`type`, `zero`, `nice`) and no `brush`. Nothing about it is
 * inferred from the data, so the authored and lowered shapes are the same one.
 */
export interface PlotScaleFacetOptions extends PlotScalePositionBase {
  /** Hidden when `false`; a string anchors it to a side. */
  axis?: PlotAxisAnchor;
  domain?: ExpressibleDomain;
  /** Spacing between facets as a fraction of the step. */
  gap?: number;
  /** Tick-label format for the facet labels (e.g. a numeric bucket as a duration). */
  format?: ExpressibleFormat;
  /**
   * Height of each `fy` row, as a row count such as `'12r'`.
   */
  row_height?: Rows;
}

const plotScaleFacetOptionsSchema = ts.exact<PlotScaleFacetOptions>()(
  blocksDocument.def(
    'PlotScaleFacetOptions',
    ts.allOf(
      [
        plotScalePositionBaseSchema,
        ts.object({
          axis: plotAxisAnchorSchema,
          domain: expressibleDomainSchema,
          gap: ts.number(),
          format: expressibleFormatSchema,
          row_height: rowsSchema,
        }),
      ],
      { unevaluatedProperties: false },
    ),
  ),
);

/**
 * Positional options for an axis whose continuous-vs-discrete nature isn't fixed
 * by the mark — a bar's category-or-time axis, or a `multi` plot's shared axes.
 * A flat superset of the continuous and discrete options rather than a union, so
 * a bare `{ label }` isn't ambiguous between the two. Axes the mark pins use the
 * precise {@link PlotScaleContinuousOptions} / {@link PlotScaleDiscreteOptions}.
 */
export interface PlotScaleXYOptions extends PlotScalePositionBase {
  /** Hidden when `false`; a string anchors it to a side. */
  axis?: PlotAxisAnchor;
  type?: PlotScaleContinuousType | PlotScaleDiscreteType;
  domain?: ExpressibleDomain;
  interval?: PlotScaleInterval;
  zero?: ExpressibleBoolean;
  nice?: boolean;
  percent?: boolean;
  format?: ExpressibleFormat;
  brush?: BrushOptions;
  gap?: number;
}

/**
 * Everything an x / y scale carries beyond the base — shared by the two shapes
 * that differ only in which anchors their `axis` accepts.
 */
const plotScaleXYFields = {
  type: ts.string(['linear', 'log', 'sqrt', 'symlog', 'utc', 'time', 'band', 'point']),
  domain: expressibleDomainSchema,
  interval: plotScaleIntervalSchema,
  zero: expressibleBooleanSchema,
  nice: ts.boolean(),
  percent: ts.boolean(),
  format: expressibleFormatSchema,
  brush: brushOptionsSchema,
  gap: ts.number(),
};

const plotScaleXYOptionsSchema = ts.exact<PlotScaleXYOptions>()(
  blocksDocument.def(
    'PlotScaleXYOptions',
    ts.allOf(
      [
        plotScalePositionBaseSchema,
        ts.object({
          axis: plotAxisAnchorSchema,
          ...plotScaleXYFields,
        }),
      ],
      { unevaluatedProperties: false },
    ),
  ),
);

/**
 * The band axis a horizontal bar stands on — a {@link PlotScaleXYOptions} whose
 * anchor may also be the bars themselves. The only shape that types that
 * anchor, which is what keeps `axis: "bars"` off every axis with no bars to
 * write on: a bar's own value axis, a `cell`, a facet band, a `bar_y`'s bands.
 */
export interface PlotScaleBarBandOptions extends Omit<PlotScaleXYOptions, 'axis'> {
  axis?: PlotBarsAxisAnchor;
}

const plotScaleBarBandOptionsSchema = ts.exact<PlotScaleBarBandOptions>()(
  blocksDocument.def(
    'PlotScaleBarBandOptions',
    ts.allOf(
      [
        plotScalePositionBaseSchema,
        ts.object({
          axis: plotBarsAxisAnchorSchema,
          ...plotScaleXYFields,
        }),
      ],
      { unevaluatedProperties: false },
    ),
  ),
);

/** Per-variant scales bundles — each mark binds the bundle its geometry allows. */

export interface PlotContinuousXYScales {
  x?: PlotScaleContinuousOptions;
  y?: PlotScaleContinuousOptions;
  color?: PlotScaleColorOptions;
}

export const plotContinuousXYScalesSchema = ts.exact<PlotContinuousXYScales>()(
  blocksDocument.def(
    'PlotContinuousXYScales',
    ts.object(
      {
        x: plotScaleContinuousOptionsSchema,
        y: plotScaleContinuousOptionsSchema,
        color: plotScaleColorOptionsSchema,
      },
      { additionalProperties: false },
    ),
  ),
);

/**
 * Scales for a path mark (`line_y` / `area_y`): continuous x/y + colour, plus
 * the facet bands — a path facets into small multiples (one row per `fy`
 * value over a shared x), so it carries the facet options the bars do.
 */
export interface PlotPathYScales extends PlotContinuousXYScales {
  fx?: PlotScaleFacetOptions;
  fy?: PlotScaleFacetOptions;
}

export const plotPathYScalesSchema = ts.exact<PlotPathYScales>()(
  blocksDocument.def(
    'PlotPathYScales',
    ts.object(
      {
        x: plotScaleContinuousOptionsSchema,
        y: plotScaleContinuousOptionsSchema,
        color: plotScaleColorOptionsSchema,
        fx: plotScaleFacetOptionsSchema,
        fy: plotScaleFacetOptionsSchema,
      },
      { additionalProperties: false },
    ),
  ),
);

export interface PlotMagnitudeYScales {
  x?: PlotScaleXYOptions;
  y?: PlotScaleContinuousOptions;
  color?: PlotScaleColorOptions;
  fx?: PlotScaleFacetOptions;
  fy?: PlotScaleFacetOptions;
}

export const plotMagnitudeYScalesSchema = ts.exact<PlotMagnitudeYScales>()(
  blocksDocument.def(
    'PlotMagnitudeYScales',
    ts.object(
      {
        x: plotScaleXYOptionsSchema,
        y: plotScaleContinuousOptionsSchema,
        color: plotScaleColorOptionsSchema,
        fx: plotScaleFacetOptionsSchema,
        fy: plotScaleFacetOptionsSchema,
      },
      { additionalProperties: false },
    ),
  ),
);

export interface PlotMagnitudeXScales {
  x?: PlotScaleContinuousOptions;
  y?: PlotScaleBarBandOptions;
  color?: PlotScaleColorOptions;
  fx?: PlotScaleFacetOptions;
  fy?: PlotScaleFacetOptions;
}

export const plotMagnitudeXScalesSchema = ts.exact<PlotMagnitudeXScales>()(
  blocksDocument.def(
    'PlotMagnitudeXScales',
    ts.object(
      {
        x: plotScaleContinuousOptionsSchema,
        y: plotScaleBarBandOptionsSchema,
        color: plotScaleColorOptionsSchema,
        fx: plotScaleFacetOptionsSchema,
        fy: plotScaleFacetOptionsSchema,
      },
      { additionalProperties: false },
    ),
  ),
);

export interface PlotMatrixScales {
  x?: PlotScaleDiscreteOptions;
  y?: PlotScaleDiscreteOptions;
  color?: PlotScaleColorOptions;
}

export const plotMatrixScalesSchema = ts.exact<PlotMatrixScales>()(
  blocksDocument.def(
    'PlotMatrixScales',
    ts.object(
      {
        x: plotScaleDiscreteOptionsSchema,
        y: plotScaleDiscreteOptionsSchema,
        color: plotScaleColorOptionsSchema,
      },
      { additionalProperties: false },
    ),
  ),
);

/**
 * Shared scales bag for a `multi` plot (mixed mark types). `fx` / `fy` configure
 * the facet bands when a bar layer facets; layers with no facet channel repeat
 * across every facet.
 */
export interface PlotScales {
  x?: PlotScaleXYOptions;
  y?: PlotScaleBarBandOptions;
  color?: PlotScaleColorOptions;
  fx?: PlotScaleFacetOptions;
  fy?: PlotScaleFacetOptions;
}

/** A scale whose expressible fields have been resolved — see {@link ResolvedPlotScales}. */
export type ResolvedScale<T> = Omit<T, 'format' | 'label' | 'domain' | 'zero'> & {
  format?: Format;
  label?: string;
  domain?: (string | number)[];
  zero?: boolean;
};

/**
 * {@link PlotScales} with `format`, `label`, `domain`, and `zero` expressions
 * resolved to literals before `lowerPlotScales` passes them to the element.
 */
export type ResolvedPlotScales = {
  [K in keyof PlotScales]?: ResolvedScale<NonNullable<PlotScales[K]>>;
};

export const plotScalesSchema = ts.exact<PlotScales>()(
  blocksDocument.def(
    'PlotScales',
    ts.object(
      {
        x: plotScaleXYOptionsSchema,
        y: plotScaleBarBandOptionsSchema,
        color: plotScaleColorOptionsSchema,
        fx: plotScaleFacetOptionsSchema,
        fy: plotScaleFacetOptionsSchema,
      },
      { additionalProperties: false },
    ),
  ),
);
