import { type TimeContext } from '@noemata/table/time_context.ts';
import type { ChannelSpec } from '@noemata/frames-schema/blocks/nodes/blocks/channel/channel.ts';
import type {
  PlotChannel,
  PlotCurve,
  PlotMarkType,
  ResolvedMarkChannels,
} from '@noemata/frames-schema/blocks/nodes/blocks/plot/plot_mark.ts';
import { timeAxisColumn } from '../../../../time/time_context.ts';
import {
  FILL_COLOR_MARK_TYPES,
  pathMarkDomainAxis,
  type ElementMark,
  type ElementMarkType,
} from '../plot/marks/mark.ts';
import { MarkTimeAxisMissingError } from './plot_errors.ts';
import { SERIES_COLUMN, VALUE_COLUMN } from './fold_value_series.ts';
import { PLOT2_MARK_META } from './plot_mark_meta.ts';

/**
 * The visual channels the lowering reads — a loose superset across mark types,
 * and the same one the query builder reads, so the two agree on what a resolved
 * mark carries. Every channel is a literal here: `useResolvedMarks` has already
 * substituted any expression, which it must, since these become element
 * bindings with no compiler behind them.
 */
export type PlotLoweredChannels = ResolvedMarkChannels;

/** The value-as-name columns of a value list + the series labels they fold to. */
interface ValueSeriesFold {
  exprs: string[];
  labels: string[];
}

/** A lowered mark (or marks) plus the table transform (if any) it needs. */
export interface PlotLowered {
  marks: ElementMark[];
  /** A value list to fold to long form (`__series` / `__value`). */
  fold?: ValueSeriesFold;
  /** A bare label to append as the constant `__series` column for the legend. */
  labelConstant?: string;
  /**
   * The authored constant colour of a labelled mark (a grey capacity rule, a
   * red limit line). The label still promotes to the series colour scale so
   * the mark keeps its legend entry; this pins that series to the authored
   * colour instead of whatever the scale would cycle to.
   */
  seriesColor?: string;
}

const POSITION_AXES = ['x', 'y'] as const;

/** Rect-family marks that support a corner radius (`rx`); others ignore it. */
const ROUNDED_CORNER_ELEMENTS: ReadonlySet<ElementMarkType> = new Set([
  'cell',
  'barX',
  'barY',
  'rect',
  'rectX',
  'rectY',
]);

/** Default interpolation for lines / areas when the author sets no `curve`. */
const DEFAULT_CURVE: PlotCurve = 'monotone-x';

/** Maps an authored plot mark to element marks, expanding value series when needed. */
export function lowerPlotMark(
  type: PlotMarkType,
  channels: PlotLoweredChannels,
  time: TimeContext | undefined,
): PlotLowered {
  const { value: valueKey, domain, element } = PLOT2_MARK_META[type];
  const colorChannel = FILL_COLOR_MARK_TYPES.has(element) ? 'fill' : 'stroke';
  const color = channels.color;

  // A rect spans explicit edges (`x1/x2/y1/y2`) on both continuous axes rather
  // than a value/domain pair, so it lowers directly: colour is the fill.
  if (type === 'rect') {
    const props: Record<string, ChannelSpec> = {};
    assignDefined(props, 'x1', channels.x1);
    assignDefined(props, 'x2', channels.x2);
    assignDefined(props, 'y1', channels.y1);
    assignDefined(props, 'y2', channels.y2);
    // A single x/y (widened to a bucket by the scale `interval`) instead of edges.
    assignDefined(props, 'x', firstSpec(channels.x));
    assignDefined(props, 'y', firstSpec(channels.y));
    assignDefined(props, 'inset', channels.inset);
    assignDefined(props, 'fill', color);
    assignDefined(props, 'opacity', channels.opacity);
    assignDefined(props, 'fill_opacity', channels.fill_opacity);
    assignDefined(props, 'border_radius', channels.border_radius);
    return { marks: [asPlotMark(element, props)] };
  }

  const base: Record<string, ChannelSpec> = {};

  // The domain axis defaults to the source table's time axis (the bucket when
  // bucketed, the query's own timestamp otherwise) — but only when the mark
  // actually queries data. A constant-only mark (every channel a literal)
  // resolves to no query / an empty table with no time context, so pinning the
  // axis to it would dangle. Any other bound position axis (a cell's second
  // axis) passes through.
  const hasData = hasColumnChannel(channels);
  const timeAxis = time === undefined ? undefined : timeAxisColumn(time);
  for (const axis of POSITION_AXES) {
    if (axis === valueKey) {
      continue;
    }
    const channel = firstSpec(channels[axis]);
    if (axis === domain) {
      if (channel === undefined && hasData && time !== undefined && timeAxis === undefined) {
        throw new MarkTimeAxisMissingError(type, axis, columnChannels(channels));
      }
      const resolved = channel ?? (hasData ? timeAxis : undefined);
      if (resolved !== undefined) {
        base[axis] = resolved;
      }
    } else if (channel !== undefined) {
      base[axis] = channel;
    }
  }

  // Colour is a dimension unless it IS the value (cell), where it rides per series.
  if (valueKey !== 'color' && color !== undefined) {
    base[colorChannel] = color;
  }
  // Facets partition the frame; every other scale stays shared.
  assignDefined(base, 'fx', channels.fx);
  assignDefined(base, 'fy', channels.fy);
  assignDefined(base, 'z', channels.z);
  assignDefined(base, 'opacity', channels.opacity);
  assignDefined(base, 'fill_opacity', channels.fill_opacity);
  assignDefined(base, 'stroke_width', channels.stroke_width);
  // `curve` smooths the path Plot interpolates, so only a path mark gets it. A
  // data-bearing path defaults to a smooth monotone curve; a constant-only line
  // (a flat threshold) has nothing to interpolate, so it stays bare unless the
  // author set a curve explicitly.
  if (pathMarkDomainAxis(element) !== undefined) {
    assignDefined(base, 'curve', channels.curve ?? (hasData ? DEFAULT_CURVE : undefined));
  }

  assignDefined(base, 'stroke_dasharray', channels.stroke_dasharray);
  assignDefined(base, 'inset', channels.inset);
  if (ROUNDED_CORNER_ELEMENTS.has(element)) {
    // No default radius — rect-family marks (cells included) stay square unless
    // asked. The GitHub-style rounding on a `calendar` comes from its expansion
    // authoring `border_radius` explicitly; the over-time retag to `heatmap`
    // copies an authored value forward, so it need not be handled here.
    assignDefined(base, 'border_radius', channels.border_radius);
  }
  if (element === 'dot') {
    assignDefined(base, 'r', channels.size);
    assignDefined(base, 'symbol', channels.symbol);
    assignDefined(base, 'rotate', channels.rotate);
  }

  // A value list of ≥2 columns folds to long form: one mark reading `__value`,
  // coloured by the `__series` column (which supersedes any `color` dimension).
  if (valueKey === 'x' || valueKey === 'y') {
    const exprs = columnsOf(channels[valueKey]);
    if (exprs.length >= 2) {
      const labels = exprs.map((expr, index) => labelAt(channels.label, index) ?? expr);
      const props = { ...base, [valueKey]: VALUE_COLUMN, [colorChannel]: SERIES_COLUMN };
      return { marks: [asPlotMark(element, props)], fold: { exprs, labels } };
    }
  }

  // A bare `label` (a single named series, no value-list fold) promotes to the
  // series colour so it gets a legend swatch: bind colour to `__series` and have
  // the reducer fill it with the label as a constant. `__series` is shared with
  // the fold, so labelled and folded marks land on one colour scale. An
  // authored constant colour survives the promotion as a series-colour pin —
  // the legend entry stays, coloured as authored instead of scale-cycled.
  let labelConstant: string | undefined;
  let seriesColor: string | undefined;
  if (typeof channels.label === 'string' && valueKey !== 'color') {
    if (typeof color === 'object' && typeof color.literal === 'string') {
      seriesColor = color.literal;
    }
    base[colorChannel] = SERIES_COLUMN;
    labelConstant = channels.label;
  }

  // One mark per value series; a measureless mark (dot) emits a single mark.
  const values =
    valueKey === 'color' ? toArray(color) : valueKey ? toArray(channels[valueKey]) : [undefined];
  const marks = values.map((value) => {
    const props: Record<string, ChannelSpec> = { ...base };
    if (valueKey !== undefined && value !== undefined) {
      props[valueKey === 'color' ? colorChannel : valueKey] = value;
    }
    return asPlotMark(element, props);
  });
  return { marks, labelConstant, seriesColor };
}

/**
 * The tag is computed, so the literal is an index signature TS won't narrow to a
 * specific `ElementMark` variant; `element` guarantees a valid tag.
 */
function asPlotMark(element: string, props: Record<string, ChannelSpec>): ElementMark {
  return { [element]: props } as unknown as ElementMark;
}

function labelAt(label: string | string[] | undefined, index: number): string | undefined {
  return Array.isArray(label) ? label[index] : undefined;
}

/** The SQL columns/expressions of a (possibly list-valued) channel, dropping constants. */
function columnsOf(channel: PlotChannel | undefined): string[] {
  return toArray(channel).filter((spec): spec is string => typeof spec === 'string');
}

function assignDefined(
  target: Record<string, ChannelSpec>,
  key: string,
  value: ChannelSpec | undefined,
): void {
  if (value !== undefined) {
    target[key] = value;
  }
}

/** The columns the mark's channels reference, for reporting what it could bind instead. */
function columnChannels(channels: PlotLoweredChannels): string[] {
  return [
    channels.x,
    channels.y,
    channels.fx,
    channels.fy,
    channels.color,
    channels.z,
    channels.opacity,
    channels.fill_opacity,
    channels.stroke_width,
    channels.size,
  ].flatMap((channel) =>
    toArray(channel).filter((spec): spec is string => typeof spec === 'string'),
  );
}

/** Whether any channel references a column (vs. all constants → a dataless mark). */
function hasColumnChannel(channels: PlotLoweredChannels): boolean {
  return columnChannels(channels).length > 0;
}

function firstSpec(channel: PlotChannel | undefined): ChannelSpec | undefined {
  return Array.isArray(channel) ? channel[0] : channel;
}

function toArray<T>(channel: T | T[] | undefined): Array<T | undefined> {
  if (channel === undefined) {
    return [];
  }
  return Array.isArray(channel) ? channel : [channel];
}
