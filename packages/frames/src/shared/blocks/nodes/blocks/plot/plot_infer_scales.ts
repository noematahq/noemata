import { Type, type DataType } from '@uwdata/flechette';
import type { ValuesType } from 'utility-types';
import type { AbsoluteTimerange } from '@noemata/std/timerange/timerange_types.ts';
import type { Format } from '@noemata/format/format.ts';
import { dictionaryValueType } from '@noemata/table/value_codec.ts';
import { type PlotMarkType } from '@noemata/frames-schema/blocks/nodes/blocks/plot/plot_mark.ts';
import type {
  PlotScaleContinuousType,
  PlotScaleDiscreteType,
} from '@noemata/frames-schema/blocks/nodes/blocks/plot/plot_scale.ts';
import { elementMarkBandAxes, type ElementMarkType } from '../plot/marks/mark.ts';
import { PLOT2_MARK_META } from './plot_mark_meta.ts';

/**
 * Derives default scale options from the marks in a plot. The mark's *type*
 * (its geometry) determines the defaults — independent of any authored `scales`
 * — which the caller then overlays with the author's `scales` (mark-level for a
 * single mark, `multi.scales` for a `multi` plot). Only the value axis is pinned
 * by the mark (always quantitative, with `zero` for the magnitude marks); the
 * domain axis and the color/size scales are inferred from the bound column's
 * data kind. Across marks (a `multi` plot's shared scales) kinds reconcile by
 * `precedence` and `zero` by OR.
 */

/** The data nature of a scale, before it maps to a concrete Plot scale type. */
export type PlotScaleKind = 'quantitative' | 'temporal' | 'categorical';

type AxisDefault = { kind: PlotScaleKind | 'auto'; zero?: boolean; gap?: number };

/**
 * Per-mark default scale kinds. The value axis is pinned `quantitative` (a
 * height/measure is never categorical), with `zero` on the magnitude marks
 * (area, bar). The domain axis is `'auto'` (inferred from the bound column) for
 * path/dot/rule, forced `categorical` for bars (numeric category labels stay
 * discrete; temporal data falls through to the time-bucket rect rendering), and
 * `categorical` on both axes for cells — which also default to `gap: 0` so the
 * cells of a heatmap abut.
 */
const MARK_SCALE_DEFAULTS: Record<PlotMarkType, { x: AxisDefault; y: AxisDefault }> = {
  line_y: { x: { kind: 'auto' }, y: { kind: 'quantitative' } },
  area_y: { x: { kind: 'auto' }, y: { kind: 'quantitative', zero: true } },
  bar_y: { x: { kind: 'categorical' }, y: { kind: 'quantitative', zero: true } },
  bar_x: { x: { kind: 'quantitative', zero: true }, y: { kind: 'categorical' } },
  rule_y: { x: { kind: 'auto' }, y: { kind: 'quantitative' } },
  rule_x: { x: { kind: 'quantitative' }, y: { kind: 'auto' } },
  dot: { x: { kind: 'auto' }, y: { kind: 'auto' } },
  // A small gutter between cells by default (GitHub-style); authored `gap` wins.
  cell: { x: { kind: 'categorical', gap: 0.15 }, y: { kind: 'categorical', gap: 0.15 } },
  rect: { x: { kind: 'auto' }, y: { kind: 'auto' } },
};

/**
 * The inner band of a grouped bar abuts: the facet scale already spaces the
 * groups, and padding both makes the two gaps equal so the groups stop reading
 * as groups. Authored `scales.x.gap` still wins.
 */
const FACETED_DOMAIN_GAP = 0;

/** Whether a mark's facets partition its own domain axis — grouping, not small multiples. */
function facetsOwnDomain(type: PlotMarkType, facets: PlotMarkFacets): boolean {
  const { domain } = PLOT2_MARK_META[type];
  return domain === 'x' ? facets.fx : domain === 'y' ? facets.fy : false;
}

const arrowKindMap = new Map<ValuesType<typeof Type>, PlotScaleKind>([
  [Type.Bool, 'categorical'],
  [Type.Timestamp, 'temporal'],
  [Type.Float, 'quantitative'],
  [Type.Int, 'quantitative'],
  [Type.Decimal, 'quantitative'],
  [Type.Utf8, 'categorical'],
  [Type.LargeUtf8, 'categorical'],
]);

/**
 * Map a column's Arrow type to a scale kind, for resolving `'auto'` axes. A
 * dictionary column (ClickHouse `LowCardinality`) takes the kind of its values:
 * `LowCardinality(String)` is categorical, and a `LowCardinality(UInt8)`
 * function result is quantitative.
 */
export function columnKindFromArrowType(type: DataType): PlotScaleKind | undefined {
  return arrowKindMap.get(dictionaryValueType(type).typeId);
}

type Scale = 'x' | 'y' | 'color' | 'size';

/** When several marks share a scale, the first kind present wins. */
const precedence: Record<Scale, PlotScaleKind[]> = {
  x: ['categorical', 'temporal', 'quantitative'],
  y: ['categorical', 'temporal', 'quantitative'],
  color: ['categorical', 'quantitative', 'temporal'],
  size: ['quantitative', 'categorical'],
};

const positionalKindToType: Record<PlotScaleKind, PlotScaleContinuousType | PlotScaleDiscreteType> =
  {
    quantitative: 'linear',
    temporal: 'utc',
    categorical: 'band',
  };

/** Map an inferred kind to the positional (x/y) scale type it implies. */
export function kindToPositionalScaleType(
  kind: PlotScaleKind,
): PlotScaleContinuousType | PlotScaleDiscreteType {
  return positionalKindToType[kind];
}

/** Which facet channels a mark binds — the axes Plot will partition into bands. */
interface PlotMarkFacets {
  fx: boolean;
  fy: boolean;
}

/**
 * A mark plus the data kind of the column bound to each scale, where known. The
 * caller resolves `bound` from the materialized table via
 * {@link columnKindFromArrowType}; an unbound or constant channel is omitted.
 */
export interface PlotMarkScaleInfo {
  type: PlotMarkType;
  /**
   * The `@element/plot` mark the authored type actually lowered to — what Plot
   * builds, and so what it reconciles the scales against. It is not
   * `PLOT2_MARK_META[type].element`: the over-time rewrite retags a bar/cell
   * over a bucketed time axis to its continuous rect form, and only the retagged
   * mark accepts a `utc` axis (see {@link elementMarkBandAxes}).
   */
  element: ElementMarkType;
  bound?: Partial<Record<Scale, PlotScaleKind>>;
  facets: PlotMarkFacets;
  /**
   * Which positional axes bind the mark table's time axis, and the window that
   * table's rows are displayed on. Such an axis views the whole window by
   * definition (a shifted series is re-based onto it), so the scale lowering
   * pins its domain to the window rather than the data extent — a sparse series
   * (a nested spark cell) then renders at its true position instead of
   * stretching.
   */
  alignedTime?: { x?: boolean; y?: boolean; window: AbsoluteTimerange };
  /**
   * Which positional axes bind data that is **entirely zero** — an idle
   * throughput series, a counter that never moved. Plot's domain then collapses
   * to `[0, 0]`, and d3 maps every value in an empty domain to the middle of
   * the range, so the flat line draws at mid-height under one lone tick. No
   * scale option repairs it (`zero` and `nice` both leave `[0, 0]`), and the
   * domain's top can't be authored — it is data-dependent everywhere the series
   * *isn't* flat. So the lowering supplies one; see `zeroAxisDomain`.
   *
   * Only all-zero counts, deliberately: a stack of zeros is still zero, so the
   * flag survives whatever transform Plot applies. A constant *non-zero* series
   * is left to `zero: true`, which handles it correctly (`[5, 5]` → `[0, 5]`)
   * and is the author's call to make.
   */
  allZero?: { x?: boolean; y?: boolean };
  /**
   * The format the column bound to each scale was declared with, read from the
   * mark table's `columnMeta`. A scale the author set no `format` on falls back
   * to it, so a measure declared once in the view reads the same on the axis
   * ticks, in the hover readout, and in the colour legend.
   *
   * Only a **quantitative** scale takes the fallback: a band or ordinal scale
   * carries category labels a numeric format would rewrite, and a temporal one
   * carries instants Plot labels per tick granularity. Marks sharing a scale
   * must agree on the format — see `agreedFormat`. Omitted for a channel whose
   * column declares nothing.
   */
  formats?: Partial<Record<'x' | 'y' | 'color', Format>>;
}

export interface PlotAxisKindDefault {
  kind: PlotScaleKind;
  zero: boolean;
  /** Default band padding (`0` makes cells abut); omitted leaves Plot's default. */
  gap?: number;
}

export interface PlotScaleKindDefaults {
  x?: PlotAxisKindDefault;
  y?: PlotAxisKindDefault;
  color?: PlotScaleKind;
  size?: PlotScaleKind;
}

/** Resolve a mark's axis default to a concrete kind, falling back to bound data. */
function resolveAxisKind(
  axis: AxisDefault,
  bound: PlotScaleKind | undefined,
  bandPinned: boolean,
): PlotScaleKind | undefined {
  // Plot's own channel declares this axis `band`; nothing the data says can
  // move it, and emitting anything else throws inside `Plot.plot`.
  if (bandPinned) {
    return 'categorical';
  }
  if (axis.kind === 'auto') {
    return bound;
  }
  // A categorical bar / cell over temporal data renders as bucket-wide rects on
  // a time scale (`rewriteOverTimeMark` retagged it, so it is no longer band-
  // pinned), so a temporal bound overrides the categorical default — the axis
  // becomes `utc`, not a band of one tick/bucket.
  if (axis.kind === 'categorical' && bound === 'temporal') {
    return 'temporal';
  }
  return axis.kind;
}

function reconcileKind(kinds: Set<PlotScaleKind>, scale: Scale): PlotScaleKind | undefined {
  for (const kind of precedence[scale]) {
    if (kinds.has(kind)) {
      return kind;
    }
  }
  return undefined;
}

/**
 * Default scale kinds (and `zero` / `gap`) implied by a plot's marks. Pass every mark
 * in the plot (one for a single-mark plot, all of them for `multi`); shared
 * scales reconcile across them. The caller maps the kinds to plot scale option
 * objects and overlays the authored `scales` on top.
 */
export function inferPlotScaleKinds(marks: PlotMarkScaleInfo[]): PlotScaleKindDefaults {
  const positional = { x: new Set<PlotScaleKind>(), y: new Set<PlotScaleKind>() };
  const zero = { x: false, y: false };
  const gap: { x?: number; y?: number } = {};
  const color = new Set<PlotScaleKind>();
  const size = new Set<PlotScaleKind>();

  for (const { type, element, bound = {}, facets } of marks) {
    const defaults = MARK_SCALE_DEFAULTS[type];
    const grouped = facetsOwnDomain(type, facets);
    const bandAxes = elementMarkBandAxes(element);

    for (const axis of ['x', 'y'] as const) {
      const kind = resolveAxisKind(defaults[axis], bound[axis], bandAxes.includes(axis));
      if (kind) {
        positional[axis].add(kind);
      }
      zero[axis] = zero[axis] || (defaults[axis].zero ?? false);
      const g =
        grouped && axis === PLOT2_MARK_META[type].domain ? FACETED_DOMAIN_GAP : defaults[axis].gap;
      if (g !== undefined) {
        // Tightest spacing wins when marks share an axis (a cell's 0 over a default).
        gap[axis] = gap[axis] === undefined ? g : Math.min(gap[axis], g);
      }
    }

    if (bound.color) {
      color.add(bound.color);
    }
    const sizeKind = bound.size ?? (type === 'dot' ? 'quantitative' : undefined);
    if (sizeKind) {
      size.add(sizeKind);
    }
  }

  const result: PlotScaleKindDefaults = {};

  for (const axis of ['x', 'y'] as const) {
    const kind = reconcileKind(positional[axis], axis);
    if (kind) {
      result[axis] = { kind, zero: zero[axis], ...(gap[axis] !== undefined && { gap: gap[axis] }) };
    }
  }

  const colorKind = reconcileKind(color, 'color');
  if (colorKind) {
    result.color = colorKind;
  }
  const sizeKind = reconcileKind(size, 'size');
  if (sizeKind) {
    result.size = sizeKind;
  }

  return result;
}
