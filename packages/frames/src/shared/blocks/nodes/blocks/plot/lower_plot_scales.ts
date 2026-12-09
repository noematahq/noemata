import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { AbsoluteTimerange } from '@noemata/std/timerange/timerange_types.ts';
import type { Format } from '@noemata/format/format.ts';
import type { Table } from '@noemata/table/table.ts';
import {
  barsAxisPlacement,
  isQuantitativeScaleType,
  type PlotAxisScaleOptions,
  type PlotFacetAxisScaleOptions,
  type LoweredPlotScaleOptions,
  type PlotScaleBarBandOptions,
  type PlotScaleXYOptions,
  type PlotScales,
  type ResolvedPlotScales,
  type ResolvedScale,
} from '@noemata/frames-schema/blocks/nodes/blocks/plot/plot_scale.ts';
import { normalizeColorScaleType } from '@noemata/frames-schema/blocks/nodes/blocks/color_scale/color_scale_options.ts';
import type { PlotScaleColorOptions } from '@noemata/frames-schema/blocks/nodes/blocks/plot/plot_color_scale.ts';
import {
  isChartPaletteRef,
  resolveChartPaletteRange,
} from '@noemata/frames-schema/blocks/nodes/blocks/plot/chart_palettes.ts';
import type { PlotMarkType } from '@noemata/frames-schema/blocks/nodes/blocks/plot/plot_mark.ts';
import { agreedFormat } from '@noemata/format/format_utils.ts';
import { timeContextOf } from '../../../../time/time_context.ts';
import {
  BARS_AXIS_MARK_TYPE,
  elementMarkBandAxes,
  type ElementMark,
  type ElementMarkType,
} from '../plot/marks/mark.ts';
import type { SharedColorRange } from '../../../runtime/color_scale_context.ts';
import {
  columnKindFromArrowType,
  inferPlotScaleKinds,
  kindToPositionalScaleType,
  type PlotAxisKindDefault,
  type PlotMarkScaleInfo,
  type PlotScaleKind,
} from './plot_infer_scales.ts';
import { PLOT2_MARK_META } from './plot_mark_meta.ts';
import { BlockPlotScaleError } from './plot_scale_errors.ts';
import type { ElementPlotLegend } from './element_plot.ts';

export interface PlotScaleOutputs {
  x?: PlotAxisScaleOptions;
  y?: PlotAxisScaleOptions;
  color?: LoweredPlotScaleOptions;
  opacity?: LoweredPlotScaleOptions;
  r?: LoweredPlotScaleOptions;
  /** Facet bands, forwarded as authored — nothing about them is inferred. */
  fx?: PlotFacetAxisScaleOptions;
  fy?: PlotFacetAxisScaleOptions;
  legend?: ElementPlotLegend;
}

/**
 * The scale info for one lowered mark: its type (which pins the value axis and
 * the bar/cell defaults) plus the data kind bound to each scale, read from the
 * materialized table — so an `'auto'` axis (a line's domain, a dot) resolves to
 * temporal / categorical / quantitative from the actual column rather than
 * leaving it to Plot. The colour column is whichever of `fill` / `stroke` the
 * mark uses; `r` is the size scale. Each positional and colour channel also
 * reports the format its column was declared with, which the scale lowering
 * falls back to when the author set none.
 */
export function markScaleInfo(
  type: PlotMarkType,
  mark: ElementMark,
  table: Table,
  timeAxis: string | undefined,
): PlotMarkScaleInfo {
  const { type: element, value } = fromExternalVariant(mark) as {
    type: ElementMarkType;
    value: Record<string, unknown>;
  };
  const bound: NonNullable<PlotMarkScaleInfo['bound']> = {};
  // A rect binds its positional axes via explicit edges (`x1`/`y1`), not `x`/`y`.
  assignKind(bound, 'x', table, value.x ?? value.x1);
  assignKind(bound, 'y', table, value.y ?? value.y1);
  assignKind(bound, 'color', table, value.fill ?? value.stroke);
  assignKind(bound, 'size', table, value.r);
  const formats: NonNullable<PlotMarkScaleInfo['formats']> = {};
  assignFormat(formats, 'x', table, value.x ?? value.x1);
  assignFormat(formats, 'y', table, value.y ?? value.y1);
  assignFormat(formats, 'color', table, value.fill ?? value.stroke);
  const window = timeContextOf(table)?.window;
  const alignedX = timeAxis !== undefined && (value.x ?? value.x1) === timeAxis;
  const alignedY = timeAxis !== undefined && (value.y ?? value.y1) === timeAxis;
  const zeroX = bound.x === 'quantitative' && isAllZero(table, value.x ?? value.x1);
  const zeroY = bound.y === 'quantitative' && isAllZero(table, value.y ?? value.y1);
  return {
    type,
    element,
    bound,
    ...(Object.keys(formats).length > 0 && { formats }),
    facets: { fx: value.fx !== undefined, fy: value.fy !== undefined },
    ...(window !== undefined &&
      (alignedX || alignedY) && {
        alignedTime: { ...(alignedX && { x: true }), ...(alignedY && { y: true }), window },
      }),
    ...((zeroX || zeroY) && {
      allZero: { ...(zeroX && { x: true }), ...(zeroY && { y: true }) },
    }),
  };
}

/**
 * Whether every value the channel binds is zero — the case Plot's domain
 * collapses on (see {@link PlotMarkScaleInfo.allZero}). Asked only of an axis
 * whose data is quantitative, since that is the only kind whose domain the
 * lowering would pin. A column with no finite values at all doesn't count:
 * that is an empty chart, which has its own empty state, not a flat one.
 */
function isAllZero(table: Table, channel: unknown): boolean {
  if (typeof channel !== 'string' || !table.hasColumn(channel)) {
    return false;
  }
  const column = table.getChild(channel);
  let sawNumber = false;
  for (let index = 0; index < column.length; index += 1) {
    const value = column.raw(index);
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      continue;
    }
    if (value !== 0) {
      return false;
    }
    sawNumber = true;
  }
  return sawNumber;
}

function assignKind(
  bound: NonNullable<PlotMarkScaleInfo['bound']>,
  scale: keyof NonNullable<PlotMarkScaleInfo['bound']>,
  table: Table,
  channel: unknown,
): void {
  if (typeof channel !== 'string' || !table.hasColumn(channel)) {
    return;
  }
  const kind = columnKindFromArrowType(table.getChild(channel).type);
  if (kind) {
    bound[scale] = kind;
  }
}

/** Record the format the channel's column was declared with, when it has one. */
function assignFormat(
  formats: NonNullable<PlotMarkScaleInfo['formats']>,
  scale: keyof NonNullable<PlotMarkScaleInfo['formats']>,
  table: Table,
  channel: unknown,
): void {
  if (typeof channel !== 'string') {
    return;
  }
  const format = table.columnMeta[channel]?.format;
  if (format !== undefined) {
    formats[scale] = format;
  }
}

/** Maps authored scale settings and mark-derived axis types to `@element/plot` scale options. */
export function lowerPlotScales(
  infos: PlotMarkScaleInfo[],
  authored?: ResolvedPlotScales,
  sharedColors?: SharedColorRange,
): PlotScaleOutputs {
  assertAuthoredAxisTypesFitMarks(infos, authored);
  assertBarsAxisHasBars(infos, authored);
  const kinds = inferPlotScaleKinds(infos);

  const out: PlotScaleOutputs = {};
  for (const axis of ['x', 'y'] as const) {
    const mapped = mapAxis(kinds[axis], authored?.[axis], declaredScaleFormat(infos, axis));
    if (mapped) {
      out[axis] = mapped;
    }
    // An axis bound to a mark table's time axis views that table's window by
    // definition (a shift is re-based onto it), so pin its domain to the window
    // rather than the data extent — a sparse series (e.g. a nested spark cell
    // whose sub-table has only its own buckets) then renders at its true
    // position instead of stretching to fill the axis. The author's domain wins.
    pinAlignedTimeDomain(out, axis, infos, authored?.[axis]);
    pinAllZeroDomain(out, axis, infos, authored?.[axis]);
  }
  // A facet band exists because a *mark* binds the channel, so it is emitted
  // whenever one does — authored options or not. Its presence is what tells the
  // render layer to reserve room for the facet axis.
  if (infos.some((info) => info.facets.fx)) {
    out.fx = authored?.fx ?? {};
  }
  if (infos.some((info) => info.facets.fy)) {
    out.fy = authored?.fy ?? {};
    // A mark stacked into `fy` rows (a line, an area, a vertical bar) reads as
    // one chart per row over a shared x: each row is labelled by its facet
    // value and the y ticks would repeat per row at a size nobody reads, so
    // the y axis is hidden unless the author asks for it. A `bar_x` faceted
    // on `fy` groups its bars along their own band instead, and keeps both.
    if (infos.some((info) => stackedIntoRows(info))) {
      if (authored?.y?.axis === undefined) {
        out.y = { ...out.y, axis: false };
      }
      // Rows abut so an annotation spanning the stack reads as one rule or
      // band; `fy.gap` puts the spacing back.
      if (authored?.fy?.gap === undefined) {
        out.fy = { ...out.fy, gap: 0 };
      }
    }
  }
  // Only a quantitative colour scale carries a measure to format; a categorical
  // encoding holds series names, which a numeric format would rewrite.
  const colorFormat =
    kinds.color === 'quantitative' ? declaredScaleFormat(infos, 'color') : undefined;
  const color = mapColorScale(authored?.color, colorFormat);
  if (color) {
    out.color = color;
  }
  if (sharedColors) {
    pinSharedColorRange(out, kinds.color, sharedColors);
  }
  const legend = legendPlacement(authored?.color);
  if (legend) {
    out.legend = legend;
  }
  return out;
}

/** Whether `fy` splits the mark into rows of whole charts rather than grouping its bands. */
function stackedIntoRows(info: PlotMarkScaleInfo): boolean {
  return info.facets.fy && PLOT2_MARK_META[info.type].domain === 'x';
}

/**
 * The inference can no longer emit an axis type a mark rejects
 * ({@link elementMarkBandAxes} pins those axes), but an authored `type` still
 * overrides it — and Plot would then reject the pair from inside `Plot.plot()`
 * with no attribution. Fail here instead, naming the mark, the axis and both
 * types, so the block reports it like any other authoring error.
 */
function assertAuthoredAxisTypesFitMarks(
  infos: PlotMarkScaleInfo[],
  authored: PlotScales | undefined,
): void {
  if (!authored) {
    return;
  }
  for (const axis of ['x', 'y'] as const) {
    const type = authored[axis]?.type;
    if (type === undefined || type === 'band') {
      continue;
    }
    const [info] = marksBandingAxis(infos, axis);
    if (info) {
      throw new BlockPlotScaleError(
        `@block/plot: "${info.type}" renders as Plot's "${info.element}", whose ${axis} channel ` +
          `requires a band scale, but scales.${axis}.type is "${type}". Drop the authored type, ` +
          `or use a mark with a continuous ${axis} axis.`,
      );
    }
  }
}

/**
 * An authored axis as the lowering sees it: either XY shape, with its `format`
 * and `label` already resolved. Lowering hands both to the element, which has no
 * compiler, so an expression cannot reach here — `useResolvedScales`
 * substitutes the literals upstream, and this type is what enforces that.
 */
type PlotAuthoredAxisOptions = ResolvedScale<PlotScaleXYOptions | PlotScaleBarBandOptions>;

/**
 * The format the marks binding a scale agree their column reads as
 * ({@link agreedFormat}). Whether the scale can use it is decided where the
 * scale's type is known — only a magnitude scale can.
 */
function declaredScaleFormat(
  infos: PlotMarkScaleInfo[],
  scale: 'x' | 'y' | 'color',
): Format | undefined {
  return agreedFormat(infos.map((info) => info.formats?.[scale]));
}

/** The marks that pin `axis` to a band — the ones an authored scale has to fit. */
function marksBandingAxis(infos: PlotMarkScaleInfo[], axis: 'x' | 'y'): PlotMarkScaleInfo[] {
  return infos.filter((info) => elementMarkBandAxes(info.element).includes(axis));
}

/**
 * `axis: 'bars'` writes the band's tick labels on the bars, so every mark that
 * pins that axis to a band has to *be* a horizontal bar. Only `y` can carry the
 * anchor — no other scale shape types it — but the schema can't see whether the
 * marks oblige: a `multi` shares one `y` across marks of any kind, and a bar
 * over time is retagged to a rect whose axis is continuous. Either would
 * silently render a chart with no band labels at all, so it throws here instead.
 */
function assertBarsAxisHasBars(infos: PlotMarkScaleInfo[], authored: PlotScales | undefined): void {
  if (barsAxisPlacement(authored?.y?.axis) === null) {
    return;
  }
  const banded = marksBandingAxis(infos, 'y');
  const offender = banded.find((info) => info.element !== BARS_AXIS_MARK_TYPE);
  if (banded.length === 0 || offender) {
    throw new BlockPlotScaleError(
      `@block/plot: scales.y.axis anchors the band's labels to the bars — but ${
        offender
          ? `"${offender.type}" renders as Plot's "${offender.element}", not a horizontal bar`
          : 'no bar_x mark bands the y axis'
      }. Anchor the axis to a side instead.`,
    );
  }
}

/**
 * Pin a time axis's domain to the window its marks are displayed on. Applies
 * only when the lowered axis is temporal (`utc` — a time column that resolved
 * categorical/quantitative isn't the time axis) and the author set no domain.
 *
 * The domain is the union of every mark's window, so it does not depend on the
 * order the marks were declared in, nor on which of them a `combineLatest`
 * happened to deliver first while the others still hold an older window.
 */
function pinAlignedTimeDomain(
  out: PlotScaleOutputs,
  axis: 'x' | 'y',
  infos: PlotMarkScaleInfo[],
  authored: PlotAuthoredAxisOptions | undefined,
): void {
  if (authored?.domain !== undefined) {
    return;
  }
  let window: AbsoluteTimerange | undefined;
  for (const info of infos) {
    const bound = info.alignedTime?.[axis] ? info.alignedTime.window : undefined;
    if (bound === undefined) {
      continue;
    }
    window =
      window === undefined
        ? bound
        : { start: Math.min(window.start, bound.start), end: Math.max(window.end, bound.end) };
  }
  if (window === undefined) {
    return;
  }
  const options = out[axis];
  if (!options || options.type !== 'utc') {
    return;
  }
  options.domain = [window.start, window.end];
}

/**
 * The domain an all-zero axis gets: a unit above the baseline, so the flat
 * series draws on the floor with the axis reading `0` there. An arbitrary top,
 * but any top is — there is no data to derive one from, and the alternative is
 * d3's empty-domain behaviour, which puts "nothing happened" in the middle of
 * the chart.
 */
const ZERO_AXIS_DOMAIN: [number, number] = [0, 1];

/**
 * Pin the all-zero domain, when *every* mark on the axis is all-zero and the
 * author declared no domain of their own. One mark carrying real values is
 * enough to leave the axis alone — the others' zeros then sit on a real scale.
 */
function pinAllZeroDomain(
  out: PlotScaleOutputs,
  axis: 'x' | 'y',
  infos: PlotMarkScaleInfo[],
  authored: PlotAuthoredAxisOptions | undefined,
): void {
  if (authored?.domain !== undefined) {
    return;
  }
  const options = out[axis];
  if (!options || options.domain !== undefined || !isQuantitativeScaleType(options.type)) {
    return;
  }
  if (!infos.every((info) => info.allZero?.[axis])) {
    return;
  }
  options.domain = [...ZERO_AXIS_DOMAIN];
}

/**
 * Pin the frame-shared colour assignment onto the colour scale.
 *
 * Applies only to a **categorical** colour encoding: a continuous ramp (a
 * numeric measure on `fill`) has no categories for charts to agree on, and a
 * zipped domain → range would silently turn it discrete. Nothing authored is
 * overwritten — `sharedColorScaleKey` withholds the assignment entirely when the
 * scale sets its own `domain` / `range` / `scheme` — so reaching here means the
 * author left the colours open.
 */
function pinSharedColorRange(
  out: PlotScaleOutputs,
  kind: PlotScaleKind | undefined,
  shared: SharedColorRange,
): void {
  if (kind !== 'categorical') {
    return;
  }
  out.color = { ...out.color, domain: shared.domain, range: shared.range };
}

/** The legend's placement, if the author set one (`legend: { position }`). */
function legendPlacement(color: PlotScaleColorOptions | undefined): ElementPlotLegend | undefined {
  const legend = color?.legend;
  if (legend && typeof legend === 'object' && legend.position) {
    return { position: legend.position };
  }
  return undefined;
}

/**
 * Forward the authored colour scale to `@element/plot`'s scale options. The
 * element passes it to Plot, then reads back the materialized scale to render the
 * legend — so a scheme or explicit `domain` → `range` mapping (per-series
 * colours) drives both the marks and the legend. A named-palette range
 * (`range: { palette }`) resolves here to concrete theme-token colours matched
 * to the domain values by entry name — and implies the palette's canonical
 * domain when none is authored. `legend: false` hides the legend; showing +
 * placement is handled separately. `format` rides along for the readouts of a
 * colour-encoded measure (a heatmap tooltip), which has no axis of its own; it
 * falls back to `declaredFormat`, the format the coloured column carries.
 */
function mapColorScale(
  color: ResolvedPlotScales['color'],
  declaredFormat: Format | undefined,
): LoweredPlotScaleOptions | undefined {
  const out: LoweredPlotScaleOptions = {};
  if (color) {
    // An authored family (e.g. `threshold`) overrides the element's inference —
    // it bins a quantitative measure into discrete swatches, and its binning form
    // carries the bucket count alongside.
    const { type, n } = normalizeColorScaleType(color.type);
    if (type !== undefined) {
      out.type = type;
    }
    if (n !== undefined) {
      out.n = n;
    }
    if (color.scheme !== undefined) {
      out.scheme = color.scheme;
    }
    if (isChartPaletteRef(color.range)) {
      const resolved = resolveChartPaletteRange(color.range, color.domain);
      out.range = resolved.range;
      out.domain = resolved.domain;
    } else {
      if (color.range !== undefined) {
        out.range = color.range;
      }
      if (color.domain !== undefined) {
        out.domain = color.domain;
      }
    }
    if (color.reverse !== undefined) {
      out.reverse = color.reverse;
    }
    if (color.unknown !== undefined) {
      out.unknown = color.unknown;
    }
    if (color.format !== undefined) {
      out.format = color.format;
    }
    if (color.legend === false) {
      out.legend = false;
    }
  }
  if (out.format === undefined && declaredFormat !== undefined) {
    out.format = declaredFormat;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function mapAxis(
  inferred: PlotAxisKindDefault | undefined,
  authored: PlotAuthoredAxisOptions | undefined,
  declaredFormat: Format | undefined,
): PlotAxisScaleOptions | undefined {
  const inferredType = inferred ? kindToPositionalScaleType(inferred.kind) : undefined;
  const type = authored?.type ?? inferredType;

  const out: PlotAxisScaleOptions = {};
  if (type !== undefined) {
    out.type = type;
  }
  // The value axis is `zero` by default for magnitude marks (area / bar); the
  // author can still set it (or the others) explicitly.
  if ((authored?.zero ?? inferred?.zero) === true) {
    out.zero = true;
  }
  if (authored?.label !== undefined) {
    out.label = authored.label;
  }
  if (authored?.domain !== undefined) {
    out.domain = authored.domain;
  }
  if (authored?.interval !== undefined) {
    out.interval = authored.interval;
  }
  if (authored?.ticks !== undefined) {
    out.ticks = authored.ticks;
  }
  // The author's format, else the one the bound column declares — so a measure
  // formatted once in the view reads the same on the ticks and in the readouts.
  // Only a magnitude axis takes the default: a band carries category labels a
  // numeric format would rewrite, and a temporal axis carries instants Plot
  // labels at the granularity each tick falls on. An authored format still
  // applies to either, since it names that axis specifically.
  const format = authored?.format ?? (isQuantitativeScaleType(type) ? declaredFormat : undefined);
  if (format !== undefined) {
    out.format = format;
  }
  if (authored?.brush !== undefined) {
    out.brush = authored.brush;
  }
  if (authored?.nice !== undefined) {
    out.nice = authored.nice;
  }
  if (authored?.percent !== undefined) {
    out.percent = authored.percent;
  }
  if (authored?.grid !== undefined) {
    out.grid = authored.grid;
  }
  if (authored?.reverse !== undefined) {
    out.reverse = authored.reverse;
  }
  // Band-scale spacing: the author wins, else a mark default (cells default to 0).
  const gap = authored?.gap ?? inferred?.gap;
  if (gap !== undefined) {
    out.gap = gap;
  }
  // Forward the axis anchor as-authored (`false` hides it; `'top'` / `'right'` /
  // … position it), not collapsed to a boolean.
  if (authored?.axis !== undefined) {
    out.axis = authored.axis;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}
