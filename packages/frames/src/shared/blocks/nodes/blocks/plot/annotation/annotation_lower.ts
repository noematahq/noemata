import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { ChannelSpec } from '@noemata/frames-schema/blocks/nodes/blocks/channel/channel.ts';
import { Table } from '@noemata/table/table.ts';
import { withArrayColumn } from '@noemata/table/with_array_column.ts';
import { withConstantColumn } from '@noemata/table/with_constant_column.ts';
import { chartPaletteEntryValue } from '@noemata/frames-schema/blocks/nodes/blocks/plot/chart_palettes.ts';
import type { ValueComparator } from '@noemata/frames-schema/workflows/detection/alert_schema.ts';
import type { PlotAnnotationLineStyle } from '@noemata/frames-schema/blocks/nodes/blocks/plot/annotation/annotation_schema.ts';
import type { MarkWithDataTable } from '../mark_with_data_table.ts';
import type { ElementMark } from '../marks/mark.ts';
import type {
  ResolvedPlotAnnotation,
  ResolvedPlotAnnotationColor,
  ResolvedPlotAnnotationFacet,
  ResolvedPlotPointAnnotation,
  ResolvedPlotRangeAnnotation,
  ResolvedPlotThresholdAnnotation,
} from './annotation_resolve.ts';

/**
 * Lower resolved annotations to `@element/plot` marks paired with their data
 * tables. Every entry in the output {@link MarkWithDataTable} list feeds
 * directly into the plot's mark array — annotations piggyback on the plot's
 * scales, so scale inference reads only the primary marks.
 *
 * Colouring: a `{ severity: '<entry>' }` shorthand resolves to the palette
 * token for that entry as a literal (one colour per annotation entry). A raw
 * {@link ChannelSpec} passes through — a column of CSS strings for per-row
 * colouring, or a `{ literal }` constant. Per-row severity colouring goes
 * through the raw form: normalize the column values to CSS strings in SQL
 * first (e.g. via a `CASE severity WHEN 'critical' THEN 'var(...)' …` view).
 *
 * `line` maps to `stroke_dasharray` on rules; `fill_opacity` on a range
 * defaults to 0.07; `breach_opacity` on a threshold defaults to 0 (no fill).
 */

/**
 * A single-row constant table for annotations that need no data. The row
 * carries a placeholder column so `numRows` is 1 — `Table.fromDocuments([{}])`
 * produces a 0-row, 0-column table, which Plot skips over even when every
 * channel is a constant literal.
 */
const CONSTANT_TABLE = Table.fromDocuments([{ __row: 0 }]);

const DASH_PATTERN: Record<PlotAnnotationLineStyle, string | undefined> = {
  solid: undefined,
  dashed: '4 3',
  dotted: '1 3',
};

const DEFAULT_RANGE_FILL_OPACITY = 0.07;

const ANNOTATION_SEVERITY_PALETTE = 'annotation_severity' as const;

/** Synthetic column carrying the top row's `fy` value for a pinned caption or marker. */
const TOP_ROW_COLUMN = '__annotation_row';

/** Annotation marks read once per stack: the marker glyph and the caption. */
const PINNED_ANNOTATION_ELEMENTS: ReadonlySet<string> = new Set(['dot', 'text']);

export function lowerAnnotations(
  annotations: readonly ResolvedPlotAnnotation[],
  tables: readonly Table[],
): MarkWithDataTable[] {
  const marks: MarkWithDataTable[] = [];
  for (let index = 0; index < annotations.length; index++) {
    const annotation = annotations[index]!;
    const unwrapped = fromExternalVariant(annotation) as unknown as
      | { type: 'point'; value: ResolvedPlotPointAnnotation }
      | { type: 'range'; value: ResolvedPlotRangeAnnotation }
      | { type: 'threshold'; value: ResolvedPlotThresholdAnnotation };
    // An annotation with no authored `from` reads no data — Plot needs at
    // least one datum to render a constant-channel mark though, so hand it a
    // one-row placeholder. A data-bound annotation whose query matched no
    // rows keeps its 0-row table, so it draws nothing (right thing: no rows,
    // no annotations).
    const table =
      unwrapped.value.from === undefined ? CONSTANT_TABLE : (tables[index] ?? CONSTANT_TABLE);
    for (const entry of lowerAnnotation(unwrapped, table)) {
      marks.push(entry);
    }
  }
  return marks;
}

/**
 * Pin the unfaceted captions and markers among lowered annotation marks to the
 * top `fy` row (`topRow`, the first value of the plot's facet domain). An
 * annotation without a facet channel repeats in every facet, so its rule or
 * band spans every row, and pinning makes its caption and marker draw once
 * above the stack. Plot forbids `x` on a mark drawn over the whole frame
 * (`facet: 'super'`), so the pin is a facet channel over a constant column.
 * `topRow` is absent on a plot without `fy` rows, which leaves the marks as is.
 */
export function pinAnnotationsToTopRow(
  marks: readonly MarkWithDataTable[],
  topRow: unknown,
): readonly MarkWithDataTable[] {
  return topRow === undefined ? marks : marks.map((entry) => pinToTopRow(entry, topRow));
}

function pinToTopRow(entry: MarkWithDataTable, topRow: unknown): MarkWithDataTable {
  const { type, value } = fromExternalVariant(entry.mark) as {
    type: string;
    value: Record<string, unknown>;
  };
  if (!PINNED_ANNOTATION_ELEMENTS.has(type) || value.fx !== undefined || value.fy !== undefined) {
    return entry;
  }
  return {
    mark: asPlotMark(type, { ...value, fy: TOP_ROW_COLUMN }),
    table: withConstantColumn(entry.table, TOP_ROW_COLUMN, topRow),
  };
}

type UnwrappedAnnotation =
  | { type: 'point'; value: ResolvedPlotPointAnnotation }
  | { type: 'range'; value: ResolvedPlotRangeAnnotation }
  | { type: 'threshold'; value: ResolvedPlotThresholdAnnotation };

function lowerAnnotation(unwrapped: UnwrappedAnnotation, table: Table): MarkWithDataTable[] {
  const { color, table: withColor } = applyColor(table, unwrapped.value.color);
  if (unwrapped.type === 'point') {
    return lowerPoint(unwrapped.value, withColor, color);
  }
  if (unwrapped.type === 'range') {
    return lowerRange(unwrapped.value, withColor, color);
  }
  return lowerThreshold(unwrapped.value, withColor, color);
}

/**
 * Resolve the authored colour to what the mark hands Plot for a stroke /
 * fill channel, plus any table update needed to back a per-row value.
 *
 * - `{ severity: { literal: 'critical' } }` → a `{ literal }` CSS colour
 *   from a single palette lookup.
 * - `{ severity: '<col>' }` → a synthetic `__annotation_color` column with
 *   each row's severity mapped through the palette (see
 *   {@link applyMappedChannel} for why this materialises a column rather
 *   than using a function accessor).
 * - A raw {@link ChannelSpec} — passthrough (Plot reads a bare column as
 *   a colour channel, or renders the literal directly).
 */
function applyColor(
  table: Table,
  color: ResolvedPlotAnnotationColor | undefined,
): { color: ChannelSpec | undefined; table: Table } {
  if (color === undefined) {
    return { color: undefined, table };
  }
  if (typeof color === 'object' && color !== null && 'severity' in color) {
    const resolved = applyMappedChannel(table, color.severity, COLOR_COLUMN, (name) =>
      chartPaletteEntryValue(ANNOTATION_SEVERITY_PALETTE, name),
    );
    return { color: resolved.value, table: resolved.table };
  }
  return { color: color as ChannelSpec, table };
}

const COLOR_COLUMN = '__annotation_color';

/**
 * Resolve the authored line style to what the mark hands Plot for
 * `strokeDasharray`. `{ literal: 'dashed' }` returns the constant dash
 * string; a bare column name materialises `__annotation_dasharray` with
 * each row's dash pattern; `undefined` returns `undefined` and Plot's
 * default (solid) stands. See {@link applyMappedChannel} for the shared
 * pattern.
 */
function applyLine(
  table: Table,
  line: ChannelSpec | undefined,
): { dash: string | undefined; table: Table } {
  if (line === undefined) {
    return { dash: undefined, table };
  }
  const resolved = applyMappedChannel(
    table,
    line,
    DASHARRAY_COLUMN,
    (name) => DASH_PATTERN[name as PlotAnnotationLineStyle] ?? '',
  );
  const value = resolved.value;
  // Plot's `strokeDasharray` takes a string; the literal-solid case yields
  // an empty string (from `DASH_PATTERN.solid ?? ''` inside
  // {@link applyMappedChannel}) — collapse it to `undefined` so the caller
  // skips the attribute rather than stamping `stroke-dasharray=""`.
  if (value === undefined) {
    return { dash: undefined, table: resolved.table };
  }
  if (typeof value === 'string') {
    return { dash: value === '' ? undefined : value, table: resolved.table };
  }
  const literal = (value as { literal?: unknown }).literal;
  if (typeof literal !== 'string' || literal === '') {
    return { dash: undefined, table: resolved.table };
  }
  return { dash: literal, table: resolved.table };
}

const DASHARRAY_COLUMN = '__annotation_dasharray';

/**
 * Shared plumbing for stroke / stroke-dasharray channels that Plot won't
 * accept as function accessors: a `{ literal }` returns the mapped
 * constant, a bare column name materialises `synthName` with each row's
 * mapped value, and any other resolved shape passes through untouched.
 *
 * `mapValue('')` is used for missing source values, so `map` should treat
 * the empty string as "no value" (returning an empty output string for
 * `strokeDasharray`, or the palette's fallback for `stroke`).
 */
function applyMappedChannel(
  table: Table,
  spec: ChannelSpec,
  synthName: string,
  mapValue: (rawValue: string) => string,
): { value: ChannelSpec; table: Table } {
  if (typeof spec === 'string') {
    // A missing column would produce a full-length column of the
    // fallback mapping; short-circuit to a constant literal instead, so
    // the caller doesn't allocate a synthetic column of the same value
    // for every row.
    if (table.tryGetChild(spec) === null || table.tryGetChild(spec) === undefined) {
      return { value: { literal: mapValue('') }, table };
    }
    const values = readColumnStrings(table, spec).map((v) => mapValue(v ?? ''));
    return { value: synthName, table: withArrayColumn(table, synthName, values) };
  }
  if (typeof spec === 'object' && 'literal' in spec) {
    return { value: { literal: mapValue(spec.literal as string) }, table };
  }
  return { value: spec, table };
}

/** Read a column's string values as a plain array, aligning with the table's row order. */
function readColumnStrings(table: Table, name: string): (string | undefined)[] {
  const column = table.tryGetChild(name);
  if (column === null || column === undefined) {
    return new Array<string | undefined>(table.numRows).fill(undefined);
  }
  return Array.from(column.toArray(), (v) => (typeof v === 'string' ? v : undefined));
}

function lowerPoint(
  point: ResolvedPlotPointAnnotation,
  table: Table,
  color: ChannelSpec | undefined,
): MarkWithDataTable[] {
  const marks: MarkWithDataTable[] = [];
  const { tooltip, table: withTooltip } = withTooltipMetadata(table, point);
  const { dash, table: taggedTable } = applyLine(withTooltip, point.line);
  const facets = facetProps(point);
  const ruleProps: Record<string, unknown> = { x: point.x, ...facets };
  if (color !== undefined) {
    ruleProps.stroke = color;
  }
  if (dash !== undefined) {
    ruleProps.stroke_dasharray = dash;
  }
  if (tooltip !== undefined) {
    ruleProps.tooltip = tooltip;
  }
  marks.push({ mark: asPlotMark('ruleX', ruleProps), table: taggedTable });

  // The marker glyph sits at the top edge of the plot area (`frameAnchor: 'top'`
  // needs no y — the mark contributes nothing to the y-scale, only to x — and
  // the rule below meets its base). `dot` is filled, `ring` is stroke-only.
  const marker = point.marker ?? 'dot';
  if (marker !== 'none') {
    const dotProps: Record<string, unknown> = {
      x: point.x,
      ...facets,
      frameAnchor: 'top',
      r: 4,
    };
    if (marker === 'dot') {
      if (color !== undefined) {
        dotProps.fill = color;
      }
    } else {
      dotProps.fill = { literal: 'none' };
      if (color !== undefined) {
        dotProps.stroke = color;
      }
      dotProps.stroke_width = 1.5;
    }
    marks.push({ mark: asPlotMark('dot', dotProps), table: taggedTable });
  }

  // The label renders as an in-frame caption right of the marker, vertically
  // centred on the marker's centre (`frameAnchor: 'top'` puts both at the
  // same y — the top of the plot area). If the caption would overflow the
  // right edge, the post-mount render transform mirrors it to the marker's
  // left. A `{ literal }` label paints the same text on every row; a bare
  // column reference paints per-row text (each change annotation carrying
  // its own kind, say). The tooltip still surfaces the label on hover, so a
  // busy strip stays readable at the card even when the in-frame captions
  // start to crowd.
  const captionColumn = resolveCaptionColumn(taggedTable, point.label);
  const captionTable = captionColumn?.table ?? taggedTable;
  if (captionColumn !== undefined) {
    const textProps: Record<string, unknown> = {
      x: point.x,
      ...facets,
      text: captionColumn.column,
      frameAnchor: 'top',
      dx: MARKER_RADIUS + CAPTION_MARGIN,
      textAnchor: 'start',
      fontSize: CAPTION_FONT_SIZE,
      stroke: { literal: 'none' },
      render: renderPointCaptionBackground,
    };
    if (color !== undefined) {
      textProps.fill = color;
    }
    marks.push({ mark: asPlotMark('text', textProps), table: captionTable });
  }

  return marks;
}

/**
 * Resolve the caption's data column: a `{ literal }` label materialises a
 * constant column, a bare column reference passes through, and any other
 * shape (an unresolved expression, an absent slot) yields no caption.
 */
function resolveCaptionColumn(
  table: Table,
  label: ChannelSpec | undefined,
): { column: string; table: Table } | undefined {
  if (label === undefined) {
    return undefined;
  }
  if (typeof label === 'string') {
    return { column: label, table };
  }
  const literal = literalOf(label);
  if (literal !== undefined) {
    return { column: CAPTION_COLUMN, table: withConstantColumn(table, CAPTION_COLUMN, literal) };
  }
  return undefined;
}

const MARKER_RADIUS = 4;

function lowerRange(
  range: ResolvedPlotRangeAnnotation,
  table: Table,
  color: ChannelSpec | undefined,
): MarkWithDataTable[] {
  const marks: MarkWithDataTable[] = [];
  const facets = facetProps(range);
  const props: Record<string, unknown> = { x1: range.x1, x2: range.x2, ...facets };
  if (color !== undefined) {
    props.fill = color;
  }
  props.fill_opacity = range.fill_opacity ?? DEFAULT_RANGE_FILL_OPACITY;
  const { tooltip, table: taggedTable } = withTooltipMetadata(table, range);
  if (tooltip !== undefined) {
    props.tooltip = tooltip;
  }
  marks.push({ mark: asPlotMark('rect', props), table: taggedTable });

  // A literal label renders as an in-frame caption centred horizontally on the
  // range's midpoint (`(x1 + x2) / 2`) and vertically centred on the rect's
  // top edge (`frameAnchor: 'top'` puts the anchor at the plot area's top;
  // `dominant-baseline: central` centres the glyph bbox on it). Column labels
  // flow to the tooltip already; a per-row caption on every row would double
  // the ink on a busy chart, so we only render the literal here.
  const captionText = literalOf(range.label);
  if (captionText !== undefined && typeof range.x1 === 'string' && typeof range.x2 === 'string') {
    const captionTable = withConstantColumn(taggedTable, CAPTION_COLUMN, captionText);
    const x1Col = range.x1;
    const x2Col = range.x2;
    const textProps: Record<string, unknown> = {
      x: (row: Record<string, unknown>) => midpoint(row[x1Col], row[x2Col]),
      ...facets,
      text: CAPTION_COLUMN,
      frameAnchor: 'top',
      textAnchor: 'middle',
      fontSize: CAPTION_FONT_SIZE,
      stroke: { literal: 'none' },
      render: renderCaptionBackground,
    };
    if (color !== undefined) {
      textProps.fill = color;
    }
    marks.push({ mark: asPlotMark('text', textProps), table: captionTable });
  }
  return marks;
}

/**
 * The facet channels an annotation binds, for every mark it lowers to — a
 * caption or marker confined to a row must facet with its rule.
 */
function facetProps(annotation: ResolvedPlotAnnotationFacet): Record<string, ChannelSpec> {
  const props: Record<string, ChannelSpec> = {};
  if (annotation.fx !== undefined) {
    props.fx = annotation.fx;
  }
  if (annotation.fy !== undefined) {
    props.fy = annotation.fy;
  }
  return props;
}

/** Numeric midpoint of two values, treating Date instances as their epoch. */
function midpoint(a: unknown, b: unknown): number {
  const na = a instanceof Date ? a.getTime() : Number(a);
  const nb = b instanceof Date ? b.getTime() : Number(b);
  return (na + nb) / 2;
}

/** Extract the literal string from a ChannelSpec, or undefined for anything else. */
function literalOf(value: ChannelSpec | undefined): string | undefined {
  if (typeof value === 'object' && value !== null && 'literal' in value) {
    const { literal } = value;
    return typeof literal === 'string' ? literal : undefined;
  }
  return undefined;
}

/** Synthetic column names carrying literal label / detail values row-wise. */
const LITERAL_LABEL_COLUMN = '__annotation_label';
const LITERAL_DETAIL_COLUMN = '__annotation_detail';
const CAPTION_COLUMN = '__annotation_caption';

/**
 * Resolve the annotation's `label` / `detail` slots to the mark's `tooltip`
 * bag — column names the event extractor reads at the hovered row's index.
 *
 * The two slots each accept either a bare column name (per-row lookup) or a
 * `{ literal }` (pinned constant on every row). Column names pass through as
 * strings; a literal is materialized as a constant column on the paired
 * table, so the extractor always reads a column and the tooltip renderer
 * needs no special case. Absent slots stay absent — the extractor treats a
 * missing tooltip column as "no row for this event".
 */
function withTooltipMetadata(
  table: Table,
  entry: { label?: ChannelSpec; detail?: ChannelSpec },
): { tooltip: { label?: string; detail?: string } | undefined; table: Table } {
  let out = table;
  const labelColumn = tooltipColumn(entry.label, LITERAL_LABEL_COLUMN, (name, value) => {
    out = withConstantColumn(out, name, value);
  });
  const detailColumn = tooltipColumn(entry.detail, LITERAL_DETAIL_COLUMN, (name, value) => {
    out = withConstantColumn(out, name, value);
  });
  if (labelColumn === undefined && detailColumn === undefined) {
    return { tooltip: undefined, table: out };
  }
  return {
    tooltip: {
      ...(labelColumn !== undefined && { label: labelColumn }),
      ...(detailColumn !== undefined && { detail: detailColumn }),
    },
    table: out,
  };
}

/**
 * The column name for a tooltip slot: the slot's own column reference for a
 * bare string, the synthetic name (with a materialized constant column) for a
 * literal, undefined for an absent slot.
 */
function tooltipColumn(
  value: ChannelSpec | undefined,
  syntheticName: string,
  materialize: (name: string, value: string) => void,
): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'object' && 'literal' in value && typeof value.literal === 'string') {
    materialize(syntheticName, value.literal);
    return syntheticName;
  }
  return undefined;
}

function lowerThreshold(
  threshold: ResolvedPlotThresholdAnnotation,
  table: Table,
  color: ChannelSpec | undefined,
): MarkWithDataTable[] {
  const at = drawableComparator(threshold.at);
  if (at === null) {
    return [];
  }
  const marks: MarkWithDataTable[] = [];
  // Threshold default is `dashed`; missing `line` falls to the default here
  // rather than through `applyLine`, which reads `line` as "solid" default.
  const { dash: resolvedDash, table: withDash } = applyLine(table, threshold.line);
  const dash = resolvedDash ?? DASH_PATTERN.dashed!;
  const operands = comparatorOperands(at);
  // A threshold's `label` is authored as a literal in the common case
  // (`{ literal: 'SLO 500 ms' }`), so it becomes a caption in the plot's
  // right margin at each operand y. A column-shaped label would need per-row
  // data; a threshold reads no data, so a column ref here is dropped rather
  // than fabricated. `Plot.text` takes the same y-scale as the rule and adds
  // no extra domain entries.
  const captionText = literalOf(threshold.label);
  for (const y of operands) {
    const props: Record<string, unknown> = { y };
    if (color !== undefined) {
      props.stroke = color;
    }
    if (dash !== undefined) {
      props.stroke_dasharray = dash;
    }
    marks.push({ mark: asPlotMark('ruleY', props), table: withDash });
    if (captionText !== undefined) {
      // Plot.text reads `text` as a column name off the data — a bare string
      // there names a column that must exist. So carry the caption inside the
      // paired table as a synthetic `__caption` column and bind `text` to it.
      // A small render transform draws a subtle-bordered white background rect
      // behind each glyph run once Plot has laid the text out (the bbox is
      // only knowable then).
      const captionTable = withConstantColumn(table, CAPTION_COLUMN, captionText);
      const textProps: Record<string, unknown> = {
        y,
        text: CAPTION_COLUMN,
        frameAnchor: 'right',
        // dx offsets the caption inward from the right frame edge. dy is
        // handled by the render transform, which sets `dominant-baseline:
        // central` on the text once the rect is inserted so the glyphs
        // centre on the threshold line.
        dx: -CAPTION_MARGIN,
        fontSize: CAPTION_FONT_SIZE,
        // Suppress Plot's default text halo. It renders the text with a
        // `currentColor` stroke at `paint-order: stroke fill`, which reads as
        // a dark drop-shadow around each glyph over our background rect.
        stroke: { literal: 'none' },
        render: renderCaptionBackground,
      };
      if (color !== undefined) {
        textProps.fill = color;
      }
      marks.push({ mark: asPlotMark('text', textProps), table: captionTable });
    }
  }
  // Breach fill goes through Plot's `render` hook so an open-ended comparator
  // (`above` / `below` / the outer side of `outside`) can extend the rect to a
  // frame edge without extending the y-domain. Each rect pins y1 = y2 = the
  // comparator's finite anchor so the y-scale learns about that value and
  // nothing more; the render closure reads the resolved y-scale at render time
  // and stretches the rect to the requested frame edges. The `between` case
  // falls through this same path and renders a finite band.
  const breachOpacity = threshold.breach_opacity ?? 0;
  if (breachOpacity > 0) {
    for (const breach of comparatorBreachRects(at)) {
      const props: Record<string, ChannelSpec | number | BreachRenderFn> = {
        y1: breach.anchor,
        y2: breach.anchor,
        fill_opacity: breachOpacity,
        render: buildBreachRender(breach),
      };
      if (color !== undefined) {
        props.fill = color;
      }
      marks.push({ mark: asPlotMark('rect', props), table });
    }
  }
  return marks;
}

/** The y positions the threshold's comparator rules sit at. */
/** The comparator when every operand is a number; `null` when it or an operand resolved to null. */
function drawableComparator(
  at: ValueComparator<number | null> | null,
): ValueComparator<number> | null {
  if (at === null) {
    return null;
  }
  const operands = Object.values(at).flat();
  return operands.every((operand) => typeof operand === 'number')
    ? (at as ValueComparator<number>)
    : null;
}

function comparatorOperands(at: ValueComparator<number>): number[] {
  if ('above' in at) {
    return [at.above];
  }
  if ('below' in at) {
    return [at.below];
  }
  if ('between' in at) {
    return [at.between[0], at.between[1]];
  }
  return [at.outside[0], at.outside[1]];
}

/**
 * A breach rect's anchor value (a finite y the rect pins to the y-scale so the
 * axis includes it) plus its `extent` — which frame edges the render transform
 * stretches the rect to.
 *
 * A rect authored with finite y1 AND y2 works directly; extending the fill to
 * an unbounded edge (`above` past the top, `below` past the bottom, the outer
 * side of `outside`) is done through Plot's `render` hook, which reads the
 * resolved y-scale at render time. Emitting large sentinel numbers here
 * blows out the y-domain to those values, shrinking the primary series to a
 * flat line; `render` doesn't touch the scale, so the axis stays honest.
 */
interface BreachRect {
  /** The y value the rect pins to the y-scale (registered via y1=y2). */
  anchor: number;
  /** Which frame edges to stretch the rendered rect to. */
  extent: BreachExtent;
}

type BreachExtent =
  | { top: true; bottom: number } // extend from `bottom` (y value) up to the top of the frame
  | { top: number; bottom: true } // extend from the bottom of the frame up to `top` (y value)
  | { top: number; bottom: number }; // finite band inside the frame

function comparatorBreachRects(at: ValueComparator<number>): BreachRect[] {
  if ('above' in at) {
    return [{ anchor: at.above, extent: { top: true, bottom: at.above } }];
  }
  if ('below' in at) {
    return [{ anchor: at.below, extent: { top: at.below, bottom: true } }];
  }
  if ('between' in at) {
    const [lo, hi] = at.between;
    const min = Math.min(lo, hi);
    const max = Math.max(lo, hi);
    return [{ anchor: min, extent: { top: max, bottom: min } }];
  }
  const [lo, hi] = at.outside;
  const min = Math.min(lo, hi);
  const max = Math.max(lo, hi);
  return [
    { anchor: min, extent: { top: min, bottom: true } },
    { anchor: max, extent: { top: true, bottom: max } },
  ];
}

/**
 * The signature a Plot mark's `render` option takes. Kept local because Plot's
 * exported types are ambient and this lowering module has no `@observablehq/plot`
 * dependency — the element component is what actually calls Plot.
 */
type BreachRenderFn = (
  index: readonly number[],
  scales: { y?: ((value: number) => number) & { domain?: readonly unknown[] } },
  values: unknown,
  dimensions: {
    marginTop: number;
    marginBottom: number;
    marginLeft: number;
    marginRight: number;
    width: number;
    height: number;
  },
  context: unknown,
  next: (
    index: readonly number[],
    scales: unknown,
    values: unknown,
    dimensions: unknown,
    context: unknown,
  ) => SVGGElement,
) => SVGGElement;

/**
 * Build the `render` closure that stretches the breach rect to the requested
 * frame edges once the y-scale is resolved. Read at render time — the emit
 * step does not know the plot's y-domain.
 */
function buildBreachRender({ extent }: BreachRect): BreachRenderFn {
  return (index, scales, _values, dimensions, context, next) => {
    const g = next(index, scales, _values, dimensions, context);
    const rect = g.querySelector('rect');
    if (rect === null || scales.y === undefined) {
      return g;
    }
    const frameTop = dimensions.marginTop;
    const frameBottom = dimensions.height - dimensions.marginBottom;
    const y = (value: number): number => scales.y!(value);
    const yTop = extent.top === true ? frameTop : y(extent.top);
    const yBottom = extent.bottom === true ? frameBottom : y(extent.bottom);
    const top = Math.min(yTop, yBottom);
    const bottom = Math.max(yTop, yBottom);
    rect.setAttribute('x', String(dimensions.marginLeft));
    rect.setAttribute(
      'width',
      String(dimensions.width - dimensions.marginLeft - dimensions.marginRight),
    );
    rect.setAttribute('y', String(top));
    rect.setAttribute('height', String(Math.max(0, bottom - top)));
    return g;
  };
}

function asPlotMark(element: string, props: Record<string, unknown>): ElementMark {
  return { [element]: props } as unknown as ElementMark;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const CAPTION_PADDING_X = 3;
const CAPTION_PADDING_Y = 1;
const CAPTION_CORNER_RADIUS = 2;
const CAPTION_FONT_SIZE = 9;
const CAPTION_MARGIN = 6;

/**
 * `render` transform that wraps each caption's laid-out text in a subtly-
 * bordered background rect. The rect goes in behind the text so the caption
 * reads against the panel ground rather than against a grid line or fill it
 * overlaps. Colours come from the surrounding theme (`bg.panel` /  `border`),
 * so light and dark modes both work without configuration.
 */
const renderCaptionBackground = createCaptionRenderer(false);
const renderPointCaptionBackground = createCaptionRenderer(true);

function createCaptionRenderer(
  flipOnOverflow: boolean,
): (
  index: readonly number[],
  scales: unknown,
  values: unknown,
  dimensions: unknown,
  context: unknown,
  next: (
    index: readonly number[],
    scales: unknown,
    values: unknown,
    dimensions: unknown,
    context: unknown,
  ) => SVGGElement,
) => SVGGElement {
  return (index, scales, values, dimensions, context, next) => {
    const g = next(index, scales, values, dimensions, context);
    const pairs: Array<{ rect: SVGRectElement; text: SVGTextElement }> = [];
    for (const text of g.querySelectorAll('text')) {
      if ((text.textContent ?? '').length === 0) {
        continue;
      }
      // Hide until the two-rAF layout pass finishes; without this the text
      // paints once at Plot's initial position, then jumps a few pixels when
      // the `dy` correction lands. `visibility: hidden` keeps layout live so
      // `getBBox` still measures the real glyphs.
      text.style.visibility = 'hidden';
      // `central` centres the em box on y; Plot's default is baseline-on-y.
      text.setAttribute('dominant-baseline', 'central');
      const rect = text.ownerDocument!.createElementNS(SVG_NS, 'rect');
      rect.style.visibility = 'hidden';
      rect.setAttribute('rx', String(CAPTION_CORNER_RADIUS));
      rect.setAttribute('fill', 'var(--chakra-colors-bg-panel)');
      rect.setAttribute('stroke', 'var(--chakra-colors-border)');
      rect.setAttribute('stroke-width', '1');
      // The parent `<g>` sets `paint-order: stroke` for the text's halo; that
      // draws the rect's stroke behind its fill, which would half-hide the
      // 1px border. Override to fill-then-stroke so the border reads.
      rect.setAttribute('paint-order', 'fill');
      // Plot applies position via `transform` on the text; the rect sits
      // outside the transform, so mirror it so both land at the same spot.
      const transform = text.getAttribute('transform');
      if (transform !== null) {
        rect.setAttribute('transform', transform);
      }
      text.parentNode?.insertBefore(rect, text);
      // SVG has no z-index; the last-painted element wins. On hover, move the
      // caption's mark group to the end of its parent so a caption hidden
      // under a later mark's fill becomes readable.
      rect.setAttribute('pointer-events', 'all');
      rect.style.cursor = 'default';
      const raiseCaptionToFront = (): void => {
        const mark = rect.parentNode;
        const markParent = mark?.parentNode;
        if (mark !== null && markParent !== null && markParent !== undefined) {
          markParent.appendChild(mark);
        }
      };
      rect.addEventListener('mouseenter', raiseCaptionToFront);
      text.addEventListener('mouseenter', raiseCaptionToFront);
      pairs.push({ rect, text });
    }
    if (pairs.length > 0) {
      // Two rAFs so the CSS the app cascades onto Plot's `<text>` has settled
      // (fontFamily + fontSize are applied post-attach; a single frame can
      // still see the pre-cascade metrics). One rAF pair for the whole render
      // so all bboxes are read together, then all attributes written together
      // — one forced layout instead of one per caption.
      requestAnimationFrame(() => {
        requestAnimationFrame(() => layoutCaptions(pairs, flipOnOverflow));
      });
    }
    return g;
  };
}

/**
 * Size every caption's background rect from its text's glyph bbox, in two
 * phases: read every bbox (and every rect's screen-x for the flip check),
 * then write every attribute. Doing all reads first keeps the browser from
 * running one style/layout pass per caption.
 *
 * `dominant-baseline: central` centres the em box on y; for a monospace font
 * at 11 px the visible glyphs sit off-centre by ~3.5 px (ascender/descender
 * differ), so we add `dy = -(bbox.y + bbox.height / 2)` to bring the visible
 * bbox centre back onto y.
 */
function layoutCaptions(
  pairs: ReadonlyArray<{ rect: SVGRectElement; text: SVGTextElement }>,
  flipOnOverflow: boolean,
): void {
  interface Measurement {
    rect: SVGRectElement;
    text: SVGTextElement;
    bbox: DOMRect;
    shiftY: number;
  }
  // Phase 1: read every bbox. Skip captions detached from the SVG (Plot
  // may have replaced the tree during the two-rAF wait).
  const measured: Measurement[] = [];
  for (const pair of pairs) {
    if (!pair.text.isConnected) {
      continue;
    }
    const bbox = pair.text.getBBox();
    if (bbox.width === 0 || bbox.height === 0) {
      continue;
    }
    measured.push({ ...pair, bbox, shiftY: -(bbox.y + bbox.height / 2) });
  }
  // Phase 2: write every attribute.
  for (const m of measured) {
    m.text.setAttribute('dy', String(m.shiftY));
    m.rect.setAttribute('x', String(m.bbox.x - CAPTION_PADDING_X));
    m.rect.setAttribute('y', String(m.bbox.y + m.shiftY - CAPTION_PADDING_Y));
    m.rect.setAttribute('width', String(m.bbox.width + 2 * CAPTION_PADDING_X));
    m.rect.setAttribute('height', String(m.bbox.height + 2 * CAPTION_PADDING_Y));
  }
  if (flipOnOverflow && measured.length > 0) {
    // Phase 3 (flip only): one frame-right read shared across every caption,
    // then per-rect screen-right reads before every flip write.
    const svg = measured[0]!.rect.ownerSVGElement;
    if (svg !== null) {
      const frameRight = svg.getBoundingClientRect().right;
      for (const m of measured) {
        flipCaptionIfOverflowing(m.rect, m.text, frameRight);
      }
    }
  }
  // Reveal every caption together once its final position is written; hidden
  // captions with 0×0 bboxes stay hidden — they contributed nothing to draw.
  for (const m of measured) {
    m.text.style.visibility = '';
    m.rect.style.visibility = '';
  }
}

/**
 * If the sized rect extends past the plot's right edge, translate both text
 * and rect to the mirror-image position on the marker's left. The mirror
 * keeps the caption's distance from the marker and its horizontal length —
 * only the side flips.
 */
function flipCaptionIfOverflowing(
  rect: SVGRectElement,
  text: SVGTextElement,
  frameRight: number,
): void {
  const rectRight = rect.getBoundingClientRect().right;
  if (rectRight <= frameRight) {
    return;
  }
  // Plot applies the mark's `dx` on the parent group as `translate(dx, dy)`,
  // so the rect's effective x relative to the marker is `groupDx + rectX`.
  // Mirroring around the marker's x shifts the text transform by
  // `-2 (groupDx + rectX) - width`.
  const rectX = Number(rect.getAttribute('x'));
  const rectWidth = Number(rect.getAttribute('width'));
  const groupDx = readGroupTranslateX(text.parentNode as Element | null);
  const shift = -(2 * (groupDx + rectX) + rectWidth);
  const transform = text.getAttribute('transform') ?? '';
  const match = transform.match(/translate\(([^,]+),([^)]+)\)/);
  if (match === null) {
    return;
  }
  const tx = Number(match[1]);
  const ty = Number(match[2]);
  const newTransform = `translate(${tx + shift},${ty})`;
  text.setAttribute('transform', newTransform);
  rect.setAttribute('transform', newTransform);
}

/** Extract the `x` component of the group's `translate(x, y)` transform, or 0. */
function readGroupTranslateX(group: Element | null): number {
  if (group === null) {
    return 0;
  }
  const transform = group.getAttribute('transform') ?? '';
  const match = transform.match(/translate\(([^,)]+)/);
  return match === null ? 0 : Number(match[1]);
}
