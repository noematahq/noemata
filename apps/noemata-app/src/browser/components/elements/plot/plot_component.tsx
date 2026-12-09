import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Box } from '@chakra-ui/react';
import * as Plot from '@observablehq/plot';
import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type { ElementPlot } from '@noemata/frames/shared/blocks/nodes/blocks/plot/element_plot.ts';
import { fieldFilterLabel } from '@noemata/frames/shared/blocks/runtime/use_field_filter.ts';
import {
  AXIS_HEADER_DATE_PATTERN,
  getDateFormatter,
  getFormatter,
  getNumberFormatter,
} from '@noemata/format/format_utils.ts';
import {
  barsAxisPlacement,
  isTemporalScaleType,
  plotScaleIntervalWidthMs,
  type BrushOptions,
} from '@noemata/frames-schema/blocks/nodes/blocks/plot/plot_scale.ts';
import type { ValueRange } from '@noemata/frames/shared/blocks/runtime/range_filter.ts';
import { DEFAULT_CROSSHAIR_TOP_N } from '@noemata/frames-schema/blocks/nodes/blocks/crosshair/crosshair_schema.ts';
import {
  facetRowValues,
  markChannelValues,
} from '@noemata/frames/shared/blocks/nodes/blocks/plot/facet_rows.ts';
import { useDimensions } from '../util/use_dimensions.ts';
import { type LegendEntry } from '../util/legend_strip.tsx';
import { withoutSharedLabelPrefix } from '../util/shared_label_prefix.ts';
import { useCrosshair } from '../crosshair/crosshair_context.ts';
import { toPlotMark } from '../plot/to_plot_mark.ts';
import { useColorMode } from '../../../ui/color_mode/use_color_mode.ts';
import { axisTickFormat, buildScaleOptions } from '../plot/build_scale_options.ts';
import { applySchemeOverride } from '../plot/chart_scheme_overrides.ts';
import { extractPlotEvents, type PlotEventWindow } from '../plot/plot_event_accessor.ts';
import { extractPlotSeries } from '../plot/plot_series_accessor.ts';
import { extractHeatmapGrid } from '../plot/plot_heatmap_grid.ts';
import { effectiveSelection, filterMarksToSelection } from '../plot/plot_series_filter.ts';
import { PlotCrosshairOverlay } from '../plot/plot_crosshair_overlay.tsx';
import { plotAxisSides } from '../plot/axis_margins.ts';
import { facetRowsHeight } from '../plot/facet_rows.ts';
import {
  AXIS_TICK_PADDING,
  AXIS_TICK_SIZE,
  AXIS_TITLE_OFFSET,
  EDGE_TICK_MARGIN,
  FACET_TICK_PADDING,
  verticalMargins,
} from '../plot/plot_margins.ts';
import { applyCompactPlotOptions } from '../plot/compact_plot_options.ts';
import { barBandsForMarks } from '../plot/bar_bands.ts';
import { buildBandLabelMarks } from '../plot/bar_band_labels.ts';
import { PlotBarTooltip } from '../plot/plot_bar_tooltip.tsx';
import type { BarTooltipContext } from '../plot/bar_tooltip_rows.ts';
import { createTextMeasurer, PLOT_FONT_SIZE } from '../plot/plot_text_metrics.ts';
import { createCssColorResolver } from '../util/resolve_css_color.ts';
import { BODY_SIZING } from '../util/body_sizing.ts';
import type { LegendActions } from './plot_legend.tsx';
import { PlotLegend } from './plot_legend.tsx';
import { shadedRange, type BaseColors } from './plot_colors.ts';
import { collapseFloatNoiseDomain, formatCollapsedTick } from './float_noise_domain.ts';

/** A temporal x axis brushes the global timerange unless the author says otherwise. */
const TIMERANGE_BRUSH: BrushOptions = { timerange: {} };

/**
 * The inks an in-bar band label picks between (see `bar_band_labels.ts`):
 * the page's own foreground and background, as the design system's semantic
 * tokens. Plot needs concrete colours, so these are resolved against the chart's
 * cascade at render time — which is also what keeps them theme-aware.
 */
const LABEL_INKS = { fg: 'var(--chakra-colors-fg)', bg: 'var(--chakra-colors-bg)' };

/**
 * Room for a vertical axis's tick labels: 56px (vs Plot's 40 default) leaves
 * room for typical currency / duration / percent tick labels; large counts use
 * a compact format.
 */
const AXIS_MARGIN = 56;

/** Gap between a facet row's label and the frame edge, plus the tick mark. */
const FACET_LABEL_PADDING = 12;

/** `options` with `tickFormat` set, when there is one. */
function withTickFormat(
  options: Record<string, unknown> | undefined,
  tickFormat: ((value: unknown) => string) | null,
): Record<string, unknown> | undefined {
  return tickFormat === null ? options : { ...options, tickFormat };
}

/**
 * The side margin a row facet's labels need: the widest label as `format`
 * renders it, plus the tick and its gap.
 */
function facetLabelMargin(
  values: readonly unknown[],
  format: (value: unknown) => string,
  measureText: (text: string) => number,
): number {
  let widest = 0;
  for (const value of values) {
    widest = Math.max(widest, measureText(format(value)));
  }
  return Math.ceil(widest) + FACET_LABEL_PADDING;
}

/**
 * `aspect_ratio` is authored as "1 = square cells" regardless of scale kind. On a
 * band scale that's Plot's `aspectRatio` directly (step : step). On a temporal x,
 * one x-unit is a millisecond, so a square cell (one x-interval wide = one y-unit
 * tall) is `aspect_ratio × yInterval / xIntervalMs` — e.g. `1 / (ms per week)`.
 */
function resolveAspectRatio(
  aspectRatio: number | undefined,
  x?: { type?: string; interval?: number | string },
  y?: { interval?: number | string },
): number | undefined {
  if (aspectRatio === undefined) {
    return undefined;
  }
  const xMs = isTemporalScaleType(x?.type) ? plotScaleIntervalWidthMs(x?.interval) : undefined;
  if (xMs) {
    const yUnit = typeof y?.interval === 'number' ? y.interval : 1;
    return (aspectRatio * yUnit) / xMs;
  }
  return aspectRatio;
}

/**
 * Plot colour-scale types that render as discrete swatches. A continuous ramp
 * (`linear` / `sequential` / …) needs a gradient legend, layered on later.
 */
const DISCRETE_COLOR_TYPES = new Set(['ordinal', 'categorical']);

/**
 * Read the base categorical colour scale Plot materialized, or null if
 * continuous / absent. `pins` (label → authored constant colour, from labelled
 * rules/lines with a fixed colour) override the scale's cycling for those
 * labels; with pins the range is expanded to one colour per domain entry so
 * every downstream consumer (legend, hover fade, tooltip) sees the pinned
 * colour.
 */
function readBaseColors(
  scale: Plot.Scale | undefined,
  pins: Record<string, string> | undefined,
): BaseColors | null {
  if (!scale || !DISCRETE_COLOR_TYPES.has(String(scale.type))) {
    return null;
  }
  const domain = Array.from(scale.domain ?? []).map(String);
  const range = Array.from(scale.range ?? []).map(String);
  if (domain.length === 0 || range.length === 0) {
    return null;
  }
  if (pins && Object.keys(pins).length > 0) {
    return {
      domain,
      range: domain.map((label, index) => pins[label] ?? range[index % range.length]),
    };
  }
  return { domain, range };
}

/**
 * A categorical positional axis already lists every category as a tick label, so
 * Plot's auto-derived axis title duplicates them (rendered rotated across the
 * labels). A temporal axis shows self-evident dates, so its auto title is the raw
 * internal field name. Drop the auto title for both unless the author set one.
 */
const CATEGORICAL_AXIS_TYPES = new Set(['band', 'point', 'ordinal']);

/** An authored domain read as ascending numeric bucket edges, or `undefined` if it isn't one. */
function numericDomain(domain: (number | string)[] | undefined): number[] | undefined {
  if (!domain || domain.length === 0 || domain.some((value) => typeof value !== 'number')) {
    return undefined;
  }
  return [...(domain as number[])].sort((a, b) => a - b);
}

/**
 * Read the x-scale's visible domain as a `[min, max]` window in unix ms, so
 * event extraction can skip rows outside it. Returns `undefined` for a scale
 * whose domain isn't a numeric or temporal pair.
 */
function eventWindowFromScale(scale: Plot.Scale | undefined): PlotEventWindow | undefined {
  const domain = scale?.domain;
  if (!Array.isArray(domain) || domain.length < 2) {
    return undefined;
  }
  const [lo, hi] = domain;
  const toMs = (value: unknown): number => {
    if (value instanceof Date) {
      return value.getTime();
    }
    if (typeof value === 'number') {
      return value;
    }
    return NaN;
  };
  const min = toMs(lo);
  const max = toMs(hi);
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    return undefined;
  }
  return { min: Math.min(min, max), max: Math.max(min, max) };
}

/**
 * Component for `@element/plot` — the clean-room render element.
 *
 * Renders the lowered marks with Observable Plot, rebuilding the SVG whenever the
 * props change. The base colours come from Plot's own captured colour scale and
 * are pinned (domain → range) on later renders so colours stay fixed: selecting
 * series in the legend re-renders with only those rows (so the positional domains
 * tighten to fit), and hovering an entry fades the rest by opacity — both by
 * re-rendering, never by mutating the SVG. The crosshair / tooltip / time-brush
 * overlay is a separate sibling driven by the page context.
 */
export const PlotComponent: ComponentElement<ElementPlot> = (props) => {
  const {
    marks,
    x,
    y,
    color,
    opacity,
    r,
    fx,
    fy,
    legend,
    compact = false,
    aspectRatio,
    width: fixedWidth,
    seriesColors,
    children,
    seriesFilter,
    onFilterMenuOpenChange,
    filtersPending,
    onToggleFilter,
    activeFilterLabels,
    onBrushFilter,
  } = props;
  const { colorMode } = useColorMode();
  const legendPosition = legend?.position ?? 'top';
  // A chart with no rows in any mark would render bare axes — show the shared
  // empty state instead (a compact sparkline just stays blank).
  const { ref: chartRef, width, height } = useDimensions<HTMLDivElement>();

  // The base categorical colour scale, captured from a clean render. The effect
  // reads it through a ref (so capturing it can't cascade — the rule that bites a
  // setState the effect also reads) and mirrors it to state for the legend. Both
  // reset when the data changes, keyed on `marks`.
  const baseRef = useRef<BaseColors | null>(null);
  const marksRef = useRef(marks);
  const pinnedColorRef = useRef<string | null>(null);
  const [base, setBase] = useState<BaseColors | null>(null);
  // The selected series, or `null` for "all selected" (the default). Selection
  // filters which series are rendered; `hovered` only fades the rest visually.
  const [selected, setSelected] = useState<ReadonlySet<string> | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);

  // The full series domain comes from Plot's own captured colour scale (`base`),
  // so it's whatever Plot ordered/derived and is empty for a continuous colour
  // encoding (no legend, no filtering). The persisted `selected` is reconciled
  // against it: stale labels (the series set can change on a data refresh) are
  // dropped, and "all" collapses to `null`.
  const fullDomain = base?.domain ?? [];
  const effectiveSelected = useMemo(
    () => effectiveSelection(selected, fullDomain),
    [selected, fullDomain],
  );

  // Only the selected series are handed to Plot, so its positional domains
  // tighten to fit. Until the colour scale is captured (`base`), render
  // everything — the capture must see the full data to learn the whole domain.
  const renderedMarks = useMemo(
    () => (effectiveSelected ? filterMarksToSelection(marks, effectiveSelected) : marks),
    [marks, effectiveSelected],
  );
  // New data → drop the captured legend colours (render-time reset, the React
  // pattern). The matching `baseRef` reset happens in the effect (where refs may
  // be mutated), keyed on the same `marks`.
  const [prevMarks, setPrevMarks] = useState(marks);
  if (prevMarks !== marks) {
    setPrevMarks(marks);
    setBase(null);
  }

  const legendEntries: LegendEntry[] = useMemo(() => {
    if (compact || color?.legend === false || !base) {
      return [];
    }
    const texts = withoutSharedLabelPrefix(base.domain);
    return base.domain.map((label, index) => ({
      label,
      text: texts[index]!,
      color: base.range[index % base.range.length],
    }));
  }, [base, compact, color]);

  // The legend's quick menu drives visibility explicitly (no plain-click
  // isolate anymore). "Only show" isolates the series; "Hide" drops it from
  // whatever is currently shown. Both reconcile against the live domain first so
  // a stale label left by a data refresh can't skew the result, and collapse
  // "all" / "none" back to the `null` sentinel.
  const onlyShowSeries = useCallback(
    (label: string) => {
      const domain = base?.domain ?? [];
      setSelected(domain.length <= 1 ? null : new Set([label]));
    },
    [base],
  );

  const hideSeries = useCallback(
    (label: string) => {
      const domain = base?.domain ?? [];
      setSelected((prev) => {
        const current = effectiveSelection(prev, domain) ?? new Set(domain);
        const next = new Set(current);
        next.delete(label);
        return next.size === 0 || next.size === domain.length ? null : next;
      });
    },
    [base],
  );

  // The single categorical series (fill/stroke) column driving the legend, when
  // the marks agree on exactly one. Its filterability (a string-typed view scalar
  // binding) is decided by the reducer via `seriesFilter`.
  const legendActions = useMemo<LegendActions>(
    () => ({
      onOpenChange: onFilterMenuOpenChange,
      filtersPending,
      onOnlyShow: onlyShowSeries,
      onHide: hideSeries,
      // Filter/exclude only when the reducer resolved a filterable series column
      // and a FilterContext is in scope.
      ...(seriesFilter && onToggleFilter
        ? {
            onFilter: (label: string, operator: 'eq' | 'neq') =>
              onToggleFilter({ ...seriesFilter, value: label, operator }),
            isFiltered: (label: string, operator: 'eq' | 'neq') =>
              activeFilterLabels?.has(fieldFilterLabel(seriesFilter.column, operator, label)) ??
              false,
          }
        : {}),
      onCopy: (label: string) => void navigator.clipboard?.writeText(label),
    }),
    [
      onlyShowSeries,
      hideSeries,
      seriesFilter,
      onToggleFilter,
      activeFilterLabels,
      onFilterMenuOpenChange,
      filtersPending,
    ],
  );

  // Tick labels follow the authored `format`, else drop the prefix that string
  // categories share. `null` leaves Plot's own tick format.
  const xTickFormat = useMemo(
    () => axisTickFormat(x, () => markChannelValues(renderedMarks, 'x')),
    [renderedMarks, x],
  );
  const yTickFormat = useMemo(
    () => axisTickFormat(y, () => markChannelValues(renderedMarks, 'y')),
    [renderedMarks, y],
  );
  const fxTickFormat = useMemo(
    () => axisTickFormat(fx, () => markChannelValues(renderedMarks, 'fx')),
    [renderedMarks, fx],
  );

  // The chart's horizontal bars, stacked from the data — the half of the work
  // that doesn't depend on geometry, so a hover or a resize reuses it. Both the
  // bars-anchored labels and the hover readout are placed from this. The axis
  // owns how its values read, labels included: the same `format` its own tick
  // labels would go through.
  const barBands = useMemo(
    () => barBandsForMarks(renderedMarks, yTickFormat ?? String),
    [renderedMarks, yTickFormat],
  );

  // Cross-chart crosshair / brush. `null` outside a crosshair scope (a standalone
  // story) — the chart then renders without an overlay.
  const crosshair = useCrosshair();

  // The materialized scales of the current SVG, captured after each build so the
  // overlay can project the shared cursor into pixel space (and read a cell's
  // colour) without rebuilding.
  const [scales, setScales] = useState<{
    x: Plot.Scale;
    y: Plot.Scale;
    color?: Plot.Scale;
    fx?: Plot.Scale;
    fy?: Plot.Scale;
  } | null>(null);

  // Whether an overlay could mount at all — decided by the chart's own shape, so
  // the readings it would need aren't extracted for a chart that can't show one.
  // A chart faceted on `fx` is excluded because the overlay projects through the
  // single captured x scale, which under column faceting spans one facet while
  // the overlay spans the whole chart: the cursor would land in the wrong place
  // and a brush would commit the wrong range. Row facets (`fy`) keep one x scale
  // across the whole width, so the overlay works there — each series offsets its
  // samples by its facet's band. Lift the `fx` exclusion once the overlay can
  // resolve which column it is over.
  const crosshairPossible =
    !compact && fx === undefined && crosshair !== null && crosshair.settings.enabled;

  // (time, value) samples per series for the tooltip, coloured by the legend.
  const series = useMemo(() => {
    if (!crosshairPossible) {
      return [];
    }
    const colorForLabel = new Map(legendEntries.map((entry) => [entry.label, entry.color]));
    return extractPlotSeries(renderedMarks, (label) => colorForLabel.get(label));
  }, [crosshairPossible, renderedMarks, legendEntries]);

  // A grid mark's measure is its `fill`, so it yields no series — the tooltip
  // reads its cells instead, one row per band of the hovered column.
  const grid = useMemo(
    () => (crosshairPossible ? extractHeatmapGrid(renderedMarks) : null),
    [crosshairPossible, renderedMarks],
  );

  // Event-shape marks (rules on the time axis, spans between two instants) —
  // annotations and any hand-authored rule_x / rect without value channels.
  // Fed into the overlay alongside series. Windowed by the current x-domain
  // so a wide event mark (a change strip with thousands of rows) allocates
  // only for the events that could land in view.
  const events = useMemo(() => {
    if (!crosshairPossible) {
      return [];
    }
    const window = eventWindowFromScale(scales?.x);
    return extractPlotEvents(renderedMarks, window);
  }, [crosshairPossible, renderedMarks, scales]);

  const formatValue = useMemo(
    () => (y?.format ? getFormatter(y.format) : getNumberFormatter()),
    [y],
  );
  // A colour-encoded measure (a heatmap cell) is read out in the tooltip, so it
  // formats through its own scale; absent a format it reads as a compact number.
  const formatMeasure = useMemo(
    () => (color?.format ? getFormatter(color.format) : getNumberFormatter()),
    [color],
  );
  const isTemporalX = scales !== null && isTemporalScaleType(scales.x.type);
  const formatX = useMemo(
    () =>
      x?.format
        ? getFormatter(x.format)
        : isTemporalX
          ? getDateFormatter({ absolute: AXIS_HEADER_DATE_PATTERN })
          : getNumberFormatter(),
    [x, isTemporalX],
  );
  // A heatmap tooltip swatches each row in the colour Plot gave that cell — read
  // back off the materialized scale rather than re-derived, so it is the colour
  // on screen (hover fade and a frame-shared range included).
  const applyColor = useMemo(() => {
    const colorScale = scales?.color;
    if (!colorScale) {
      return undefined;
    }
    // Takes an `unknown`: the heatmap readout applies it to a numeric measure,
    // the bar readout to a `fill` category.
    return (value: unknown): string | undefined => {
      const color = colorScale.apply(value);
      return typeof color === 'string' ? color : undefined;
    };
  }, [scales]);
  // An authored numeric domain declares a band axis's bucket edges (a
  // `roundDown(…)` grid); a data-derived one leaves its bands plain values.
  // Sorted here, once per scale, so every reader can take the order as given.
  const xBucketEdges = useMemo(() => numericDomain(x?.domain), [x]);
  const yBucketEdges = useMemo(() => numericDomain(y?.domain), [y]);

  // Where each axis's brushed range goes. Resolving the `BrushOptions` variant
  // here keeps the overlay a pure pixel projector: a `timerange` is scope-level
  // so the crosshair commits it, while a `filter` belongs in this plot's nearest
  // FilterContext, which only the plot's own reducer can reach.
  const axisCommit = (
    axis: 'x' | 'y',
    options: BrushOptions | undefined,
  ): ((range: ValueRange) => void) | null => {
    if (!options || crosshair === null || !crosshair.settings.brush) {
      return null;
    }
    if ('filter' in options) {
      return onBrushFilter ? (range) => onBrushFilter(axis, range) : null;
    }
    const { commitBrush } = crosshair;
    return commitBrush ? (range) => commitBrush(options, range) : null;
  };
  const xCommit = axisCommit('x', x?.brush ?? (isTemporalX ? TIMERANGE_BRUSH : undefined));
  // A y brush maps pixels back through the y scale, which under `fy` faceting
  // answers for one row only — so a stacked chart brushes on x alone.
  const yCommit = fy === undefined ? axisCommit('y', y?.brush) : null;

  // The `fy` rows, read from the data once per render of new marks: the chart
  // rebuild (on hover and resize) sizes the row labels from them. An authored
  // `fy.row_height` sizes the chart from their count instead of the container,
  // so the host grows (or scrolls) to fit the stack.
  const facetRows = useMemo(
    () => (fy === undefined ? [] : facetRowValues(renderedMarks, fy.domain)),
    [renderedMarks, fy],
  );
  const axisSides = useMemo(() => plotAxisSides({ x, y, fx, fy }), [x, y, fx, fy]);
  const margins = useMemo(() => verticalMargins(compact, axisSides), [compact, axisSides]);
  const fyTickFormat = useMemo(() => axisTickFormat(fy, () => facetRows), [facetRows, fy]);
  const facetHeight = facetRowsHeight(facetRows.length, fy, margins);

  // The crosshair shows on a chart that has something to read at the cursor: a
  // value series on a continuous (invertible) x, or a grid mark's cells — those
  // hit-test their columns in pixel space, so a band x works too. (A bar over
  // time reaches here as `rectY` on a utc scale: invertible, and it yields
  // samples.)
  const showCrosshair =
    crosshairPossible &&
    scales !== null &&
    ((scales.x.invert != null && series.some((s) => s.samples.length > 0)) || grid !== null);

  // A categorical bar's own hover readout. The crosshair is time-axis
  // machinery — it reads (time, value) samples off a continuous x, which a
  // `bar_x` banded on y has none of — so this is a separate layer, and it
  // deliberately does *not* take the `crosshairPossible` gate: a `compact`
  // chart draws no axes at all, which is precisely when hovering is the only
  // way to read a bar, and a faceted one is hit-tested per facet rather than
  // excluded. It rides the scope's crosshair `enabled` — the one authored
  // switch for "charts answer the pointer" — and defaults on outside a scope,
  // where the crosshair's shared cursor would have nothing to sync with anyway.
  const showBarTooltip =
    !showCrosshair &&
    scales !== null &&
    barBands.some((mark) => mark.bands.length > 0) &&
    (crosshair === null || crosshair.settings.enabled);

  // The value axis titles the row of a bar with no colour column, exactly as it
  // titles itself: the authored label, else the column the axis is bound to.
  // Memoized so the overlay can key its readout on it and skip rebuilding the
  // card on every pointer frame.
  const barTooltipContext: BarTooltipContext = useMemo(
    () => ({
      formatValue: formatX,
      ...(applyColor && { applyColor }),
      valueLabel: typeof x?.label === 'string' ? x.label : (barBands[0]?.valueColumn ?? ''),
      topN: crosshair?.settings.topN ?? DEFAULT_CROSSHAIR_TOP_N,
    }),
    [formatX, applyColor, x, barBands, crosshair],
  );

  // Layout effect, not passive: inject the SVG before paint. `useDimensions`
  // measures pre-paint, so the chart is present and sized on the first frame —
  // otherwise the host reserves no height for a frame and neighbours jump.
  useLayoutEffect(() => {
    const container = chartRef.current;
    if (!container || width === 0) {
      return;
    }
    // New data → drop the captured base colours so the clean render recaptures.
    // So does a changed props-pinned scale: a frame-shared colour scale re-ranks
    // when a sibling chart registers new values, which moves this chart's
    // colours without its own data changing — without this the capture would
    // pin the pre-shared colours forever.
    const pinnedColor =
      color?.domain && color?.range
        ? `${color.domain.join('\u0000')}|${color.range.join('\u0000')}`
        : null;
    if (marksRef.current !== marks || pinnedColorRef.current !== pinnedColor) {
      marksRef.current = marks;
      pinnedColorRef.current = pinnedColor;
      baseRef.current = null;
    }

    // Reserve tick-label room on the side each axis is anchored to. The y axis
    // sits left by default ('right' / 'both' move/duplicate it); the x axis sits
    // bottom by default ('top' lifts it, where Plot reserves the top margin).
    // Reserve margin on sides that carry an axis.
    // `axisOccupies` answers for a data axis and a facet band alike — including
    // that an axis anchored to its bars claims no side, in either spelling.
    const barsPlacement = barsAxisPlacement(y?.axis);
    // Include the side occupied by each facet axis in the margin calculation.
    const { yOnLeft, yOnRight, xAtBottom, fxAtBottom, fyOnLeft, fyOnRight } = axisSides;
    // Horizontal axes can require margin on the perpendicular frame side.
    const hasHorizontalAxis = xAtBottom || fxAtBottom;
    // A row facet's labels are the row names (a service, a host), which run
    // longer than tick numbers, so the side they take is sized to the longest
    // one rather than clipped at the flat reservation.
    const fyLabelMargin =
      fy !== undefined && (fyOnLeft || fyOnRight)
        ? facetLabelMargin(facetRows, fyTickFormat ?? String, createTextMeasurer(container))
        : 0;

    // Turn the semantic `aspect_ratio` into Plot's raw value (band → as-is;
    // temporal x → 1 / ms-per-interval, so cells come out square).
    const effectiveAspectRatio = resolveAspectRatio(aspectRatio, x, y);

    // A band axis anchored to its bars draws its labels on them. Where each one
    // goes depends on the geometry the chart resolves to, which the label marks
    // read for themselves through Plot's `initializer` hook — so they are just
    // more marks, and the chart still renders in one pass.
    const bandLabels =
      compact || barsPlacement === null
        ? []
        : buildBandLabelMarks(barBands, {
            placement: barsPlacement,
            inks: LABEL_INKS,
            measureText: createTextMeasurer(container),
            resolveColor: createCssColorResolver(container),
          });
    const plotOptions: Plot.PlotOptions = {
      marks: [...renderedMarks.map((mark) => toPlotMark(mark)), ...bandLabels],
      width,
      // With an aspectRatio, let Plot derive the height from the width (e.g.
      // square cells) rather than stretching to the measured container height.
      // A facet row height sizes the chart from its rows, container aside.
      height:
        facetHeight !== undefined
          ? facetHeight
          : effectiveAspectRatio === undefined && height > 0
            ? height
            : undefined,
      ...(effectiveAspectRatio !== undefined && { aspectRatio: effectiveAspectRatio }),
      style: { fontSize: `${PLOT_FONT_SIZE}px`, background: 'transparent' },
      marginTop: margins.top,
      marginBottom: margins.bottom,
      // A facet axis gets the same reservation as the data axis whose side
      // it took (Plot contributes a flat 40 and never measures its labels,
      // so leaving it unset just clips sooner), widened to a row facet's
      // measured labels. Long category names on a data axis still clip.
      marginLeft:
        yOnLeft || fyOnLeft
          ? Math.max(AXIS_MARGIN, fyOnLeft ? fyLabelMargin : 0)
          : hasHorizontalAxis
            ? EDGE_TICK_MARGIN
            : 0,
      ...((yOnRight || fyOnRight) && {
        marginRight: Math.max(AXIS_MARGIN, fyOnRight ? fyLabelMargin : 0),
      }),
      axis: true,
      labelArrow: true,
      grid: true,
    };

    const xScale = withTickFormat(buildScaleOptions(x), xTickFormat);
    if (xScale) {
      plotOptions.x = xScale;
    }
    const yScale = withTickFormat(buildScaleOptions(y), yTickFormat);
    if (yScale) {
      plotOptions.y = yScale;
    }
    // Facet bands. A facet axis lists every value as a tick label, so — as with
    // a categorical x — Plot's auto-derived title just repeats the column name
    // across them; drop it unless the author set one.
    if (fx) {
      plotOptions.fx = {
        ...withTickFormat(buildScaleOptions(fx), fxTickFormat),
        ...(fx.label === undefined && { label: null }),
      };
    }
    if (fy) {
      plotOptions.fy = {
        ...withTickFormat(buildScaleOptions(fy), fyTickFormat),
        ...(fy.label === undefined && { label: null }),
      };
    }
    if (y?.type && CATEGORICAL_AXIS_TYPES.has(y.type) && y.label === undefined) {
      plotOptions.y = { ...plotOptions.y, label: null };
    }
    if (isTemporalScaleType(x?.type) && x?.label === undefined) {
      plotOptions.x = { ...plotOptions.x, label: null };
    }
    if (!compact) {
      // Keep tick marks, label gaps, and title offsets on the 4px unit.
      plotOptions.x = {
        ...plotOptions.x,
        tickSize: AXIS_TICK_SIZE,
        tickPadding: AXIS_TICK_PADDING,
        labelOffset: AXIS_TITLE_OFFSET,
      };
      plotOptions.y = {
        ...plotOptions.y,
        tickSize: AXIS_TICK_SIZE,
        tickPadding: AXIS_TICK_PADDING,
      };
      if (fx) {
        plotOptions.fx = {
          ...plotOptions.fx,
          tickPadding: FACET_TICK_PADDING,
          labelOffset: AXIS_TITLE_OFFSET,
        };
      }
      if (fy) {
        plotOptions.fy = { ...plotOptions.fy, tickPadding: FACET_TICK_PADDING };
      }
    }
    // Colour: once the base scale is captured, pin its domain → range explicitly
    // so hover can fade series and the colours stay fixed while a subset renders.
    // Before that, hand Plot the authored options untouched and read the base
    // back — capturing Plot's own domain (which is why `renderedMarks` is the
    // full data until `base` exists, and why a continuous colour scale is left
    // alone). Plot's own legend is always suppressed.
    const captured = baseRef.current;
    // Only highlight a hover that's actually on screen — hovering a deselected
    // (hidden) entry shouldn't fade the visible series with nothing to lift.
    const activeHover =
      hovered !== null && (effectiveSelected === null || effectiveSelected.has(hovered))
        ? hovered
        : null;
    plotOptions.color = captured
      ? { domain: captured.domain, range: shadedRange(captured, activeHover), legend: false }
      : applySchemeOverride({ ...(buildScaleOptions(color) ?? {}), legend: false }, colorMode);
    const opacityScale = buildScaleOptions(opacity);
    if (opacityScale) {
      plotOptions.opacity = opacityScale;
    }
    const rScale = buildScaleOptions(r);
    if (rScale) {
      plotOptions.r = rScale;
    }

    const renderPlot = () =>
      Plot.plot(
        compact
          ? applyCompactPlotOptions(
              plotOptions,
              y?.type !== undefined && CATEGORICAL_AXIS_TYPES.has(y.type),
            )
          : plotOptions,
      );
    let plot = renderPlot();
    // Collapse an inferred y domain that spans only floating-point noise. Plot
    // then renders the series with one tick, as it does for a constant series.
    // Without an authored format, the tick keeps six significant digits.
    const flatY = y?.domain === undefined ? collapseFloatNoiseDomain(plot.scale('y')) : null;
    if (flatY !== null) {
      plotOptions.y = {
        ...plotOptions.y,
        domain: flatY,
        ...(yTickFormat === null && { tickFormat: formatCollapsedTick }),
      };
      plot = renderPlot();
    }

    if (aspectRatio === undefined) {
      // Take the SVG out of the flex flow so it can't inflate the host past the
      // height `useDimensions` measured (otherwise a grow → re-measure loop).
      plot.style.position = 'absolute';
      plot.style.inset = '0';
    } else {
      // Intrinsic-height mode: Plot derived the height from the width, so there's
      // no feedback loop — let the SVG flow and size the host to its natural
      // height instead of clipping it to a fixed box.
      plot.style.display = 'block';
    }
    container.replaceChildren(plot);

    // Capture Plot's materialized scales into state (the legend colours and the
    // overlay's pixel projection) — the post-render-measurement use of a layout
    // effect. `base` is read through `baseRef`, never the state it sets, so this
    // can't cascade.
    if (!baseRef.current) {
      const colors = readBaseColors(plot.scale('color'), seriesColors);
      if (colors) {
        baseRef.current = colors;
        setBase(colors);
      }
    }
    const materializedX = plot.scale('x');
    const materializedY = plot.scale('y');
    const materializedColor = plot.scale('color');
    const materializedFx = plot.scale('fx');
    const materializedFy = plot.scale('fy');

    setScales(
      materializedX && materializedY
        ? {
            x: materializedX,
            y: materializedY,
            ...(materializedColor && { color: materializedColor }),
            ...(materializedFx && { fx: materializedFx }),
            ...(materializedFy && { fy: materializedFy }),
          }
        : null,
    );

    return () => {
      container.replaceChildren();
    };
  }, [
    marks,
    renderedMarks,
    effectiveSelected,
    x,
    y,
    color,
    opacity,
    r,
    fx,
    fy,
    compact,
    aspectRatio,
    facetRows,
    facetHeight,
    xTickFormat,
    yTickFormat,
    fxTickFormat,
    fyTickFormat,
    axisSides,
    margins,
    seriesColors,
    width,
    height,
    chartRef,
    hovered,
    barBands,
    colorMode,
  ]);

  const legendEl = (
    <PlotLegend
      entries={legendEntries}
      selected={effectiveSelected}
      onHover={setHovered}
      actions={legendActions}
      orientation={legendPosition === 'right' ? 'vertical' : 'horizontal'}
    />
  );
  const chartEl =
    children?.empty && !compact ? (
      <Box {...BODY_SIZING.plot}>{children.empty}</Box>
    ) : aspectRatio !== undefined ? (
      // Intrinsic-height mode: the chart derives its height from its width, so it
      // can't fill a fixed-height box. A wide calendar is naturally short, so
      // centre it in whatever the layout gives — a grid cell (definite height)
      // letterboxes it; a stack (indefinite) collapses to the chart's own height.
      // No crosshair overlay — these are categorical-axis grids today.
      <Box
        flex="1"
        minH={0}
        overflow="hidden"
        display="flex"
        alignItems="center"
        justifyContent="center"
      >
        <Box ref={chartRef} width="100%" />
      </Box>
    ) : (
      <Box
        {...(compact ? BODY_SIZING.plotCompact : BODY_SIZING.plot)}
        // A row-sized stack takes its own height rather than filling the host:
        // in a fixed box it scrolls, in a stack it sets the height.
        {...(facetHeight !== undefined && { height: `${facetHeight}px`, flex: 'none' })}
        position="relative"
        overflow="hidden"
      >
        {/* SVG host: Plot injects its `<svg>` here imperatively, so it stays free
            of React children. The overlay is a separate sibling. */}
        <Box ref={chartRef} position="absolute" inset="0" />
        {showCrosshair && scales && crosshair && (
          <PlotCrosshairOverlay
            crosshair={crosshair}
            series={series}
            events={events}
            grid={grid}
            xScale={scales.x}
            yScale={scales.y}
            fyScale={scales.fy}
            formatValue={formatValue}
            formatMeasure={formatMeasure}
            formatX={formatX}
            applyColor={applyColor}
            xBucketEdges={xBucketEdges}
            yBucketEdges={yBucketEdges}
            xCommit={xCommit}
            yCommit={yCommit}
          />
        )}
        {showBarTooltip && scales && (
          <PlotBarTooltip
            bands={barBands}
            valueScale={scales.x}
            bandScale={scales.y}
            fxScale={scales.fx}
            fyScale={scales.fy}
            context={barTooltipContext}
          />
        )}
      </Box>
    );

  return (
    <Box
      display="flex"
      flexDirection={legendPosition === 'right' ? 'row' : 'column'}
      // A fixed width breaks the measure-container cycle in content-sized
      // hosts (a table spark cell). Height follows: such hosts establish no
      // height either, so the plot sizes to its chart (the compact minimum)
      // instead of resolving 100% against a heightless wrapper and
      // overflowing the row.
      height={fixedWidth !== undefined ? undefined : '100%'}
      {...(fixedWidth !== undefined && {
        width: `${fixedWidth}px`,
        flexShrink: 0,
        // Auto block margins center the plot vertically in its table row.
        marginBlock: 'auto',
      })}
    >
      {legendPosition === 'top' ? (
        <>
          {legendEl}
          {chartEl}
        </>
      ) : (
        <>
          {chartEl}
          {legendEl}
        </>
      )}
    </Box>
  );
};
