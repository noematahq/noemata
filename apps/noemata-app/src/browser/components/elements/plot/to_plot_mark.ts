import * as Plot from '@observablehq/plot';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import {
  BUCKET_END,
  FILL_COLOR_MARK_TYPES,
  GRID_MARK_TYPES,
  PLOT_OPTION_RENAMES,
  type AuthoredPlotOptionKey,
  type ElementMarkType,
} from '@noemata/frames/shared/blocks/nodes/blocks/plot/marks/mark.ts';
import { categoricalColorValue } from '@noemata/frames/shared/blocks/runtime/categorical_palette.ts';
import type { MarkWithDataTable } from '@noemata/frames/shared/blocks/nodes/blocks/plot/mark_with_data_table.ts';
import type { Table } from '@noemata/table/table.ts';
import { adaptArrowTable, type ArrowTableLike } from './arrow_adapter.ts';

/** Map a mark type string to the corresponding Observable Plot mark function. */
export function getPlotMarkFn(type: string): (data: unknown, options: unknown) => Plot.Markish {
  const fn = (Plot as Record<string, unknown>)[type];
  if (typeof fn !== 'function') {
    throw new Error(`Unknown Observable Plot mark type: ${type}`);
  }
  return fn as (data: unknown, options: unknown) => Plot.Markish;
}

/**
 * `heatmap` is a virtual mark — Plot has no `Plot.heatmap`. Dispatch
 * to the right rect-family primitive at render time:
 *
 * - `interval` set (a time axis was found upstream) → `Plot.rectX`
 *   driven by `x1`/`x2` (sourced from the original `x` column and
 *   the `BUCKET_END` column the reducer derived off the bucket grid).
 *   We *don't* hand Plot the raw `interval` — `Plot.rectX` +
 *   numeric `interval` on a utc scale inflates the x domain by
 *   orders of magnitude.
 * - otherwise → `Plot.cell` (both-ordinal).
 *
 * Keeping the dispatch here means `inferScaleDefaultsFromMarks` sees
 * the heatmap mark with its own scale defaults instead of resolving
 * against whichever rect variant we'd otherwise rewrite to upstream.
 */
function buildHeatmapPlotMark(data: unknown, options: Record<string, unknown>): Plot.Markish {
  if (options.interval === undefined) {
    return Plot.cell(data as never, options as never);
  }
  const { x, interval: _interval, ...rest } = options;
  // Clip to the frame: cells are solid, band-tall blocks, so any that fall
  // outside a pinned x domain (a brushed window against not-yet-refetched data)
  // would paint straight over the axis labels in the margin.
  return Plot.rectX(data as never, { ...rest, x1: x, x2: BUCKET_END, clip: 'frame' } as never);
}

/**
 * The raw value behind a `{ literal: value }` channel, or `undefined` when the
 * channel isn't one — a column name, or an unwrapped constant. The single
 * reading of our constant-channel wrapper.
 */
export function channelLiteral(channel: unknown): unknown {
  if (channel !== null && typeof channel === 'object' && 'literal' in channel) {
    return (channel as { literal: unknown }).literal;
  }
  return undefined;
}

/**
 * Unwrap `{ literal: value }` channel values to raw values for Observable Plot.
 * Plot expects plain strings and numbers, not our typed wrapper.
 */
export function unwrapChannelValues(options: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(options)) {
    const literal = channelLiteral(value);
    result[key] = literal === undefined ? value : literal;
  }
  return result;
}

/**
 * Adapt a Noemata {@link Table} to the Arrow-like surface Observable
 * Plot expects, routing value reads through the Noemata `Column`/`Table`
 * decode boundary so codec columns yield their decoded values. The raw
 * Arrow schema is kept for structure; codec-less columns read straight
 * from Arrow (no overhead).
 */
export function adaptNoemataTable(table: Table): ArrowTableLike {
  const arrow = table.toArrow();
  return {
    schema: arrow.schema,
    numRows: table.numRows,
    getChild: (name) => {
      if (!table.hasColumn(name)) {
        return null;
      }
      const column = table.getChild(name);
      return {
        type: column.type,
        length: column.length,
        nullCount: arrow.getChild(name)?.nullCount ?? 0,
        toArray: () => column.toArray(),
        [Symbol.iterator]: () => column[Symbol.iterator](),
      };
    },
    toArray: () => table.toRecords(),
    [Symbol.iterator]: () => table[Symbol.iterator](),
  };
}

/**
 * Rename authored snake_case mark options back to Observable Plot's
 * camelCase option names (e.g. `fill_opacity` → `fillOpacity`). Keys not in
 * {@link PLOT_OPTION_RENAMES} pass through unchanged.
 */
export function renameOptionsForPlot(options: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(options)) {
    const plotKey =
      key in PLOT_OPTION_RENAMES ? PLOT_OPTION_RENAMES[key as AuthoredPlotOptionKey] : key;
    result[plotKey] = value;
  }
  return result;
}

/**
 * The colour a mark draws with when it declares none of its own: the first slot
 * of the categorical ramp, so an unlabelled series matches what the colour
 * scale would have given it as series #1.
 *
 * Plot's default is `currentColor`, which a mark inherits from the SVG — the
 * same ink the axes, ticks and grid draw in, so an uncoloured series comes out
 * as body text. Naming a token here colours the data alone: the axes keep
 * reading `currentColor` off the SVG, and a mark that carries its own
 * `fill`/`stroke` (authored, or resolved from a colour scale) keeps it.
 */
const DEFAULT_MARK_COLOR = categoricalColorValue(0);

/**
 * Apply {@link DEFAULT_MARK_COLOR} to the mark's primary colour channel when it
 * has none. Filled shapes take `fill`, the rest `stroke` —
 * {@link FILL_COLOR_MARK_TYPES} is that split, the same one `lowerPlotMark`
 * uses to place an authored or series colour, so a mark that got one there
 * already fails the `undefined` check here and keeps it.
 *
 * Two kinds colour themselves and are left alone: a grid mark
 * ({@link GRID_MARK_TYPES}) carries its measure *as* the colour channel, and a
 * `differenceY` paints by sign through `positiveFill` / `negativeFill`.
 */
export function withDefaultColor(
  type: string,
  options: Record<string, unknown>,
): Record<string, unknown> {
  if (type === 'differenceY' || GRID_MARK_TYPES.has(type as ElementMarkType)) {
    return options;
  }
  const channel = FILL_COLOR_MARK_TYPES.has(type as ElementMarkType) ? 'fill' : 'stroke';
  if (options[channel] !== undefined) {
    return options;
  }
  return { ...options, [channel]: DEFAULT_MARK_COLOR };
}

export function toPlotMark(entry: MarkWithDataTable): Plot.Markish {
  const { type, value: options } = fromExternalVariant(entry.mark);
  const data = adaptArrowTable(adaptNoemataTable(entry.table));

  // `label` is a legend/series name Plot doesn't accept as a mark option.
  // `tooltip` is metadata for the crosshair overlay's event readout
  // ({@link extractPlotEvents}) — Plot never sees it either.
  // `changes` is series-level sugar handled in the reducer (it becomes an
  // annotation reading from `@expr/query`-over-`@expr/changes`); Plot
  // never sees it.
  const {
    label: _label,
    tooltip: _tooltip,
    changes: _changes,
    ...rest
  } = options as Record<string, unknown>;
  const unwrapped = withDefaultColor(type, renameOptionsForPlot(unwrapChannelValues(rest)));

  if (type === 'heatmap') {
    return buildHeatmapPlotMark(data, unwrapped);
  }
  return getPlotMarkFn(type)(data, unwrapped);
}
