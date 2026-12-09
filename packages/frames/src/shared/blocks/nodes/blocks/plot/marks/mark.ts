import type { Keys } from '@noemata/std-types/keys.ts';
import type { PlotLineMark, PlotLineXMark, PlotLineYMark } from './line_mark.ts';
import type { PlotAreaXMark, PlotAreaYMark } from './area_mark.ts';
import type { PlotBarXMark, PlotBarYMark } from './bar_mark.ts';
import type { PlotCellMark } from './cell_mark.ts';
import type { PlotDotMark } from './dot_mark.ts';
import type { PlotHeatmapMark } from './heatmap_mark.ts';
import type { PlotRectMark, PlotRectXMark, PlotRectYMark } from './rect_mark.ts';
import type { PlotRuleYMark, PlotRuleXMark, PlotRuleXMarkProps } from './rule_mark.ts';
import type { PlotDifferenceYMark, PlotDifferenceYMarkProps } from './difference_mark.ts';
import type { PlotTextMark } from './text_mark.ts';
import type { PlotMarkStyleOptions, PlotRectStyleOptions } from './mark_style_options.ts';

export type ElementMark =
  | PlotLineMark
  | PlotLineXMark
  | PlotLineYMark
  | PlotAreaXMark
  | PlotAreaYMark
  | PlotBarXMark
  | PlotBarYMark
  | PlotCellMark
  | PlotDotMark
  | PlotHeatmapMark
  | PlotRectMark
  | PlotRectXMark
  | PlotRectYMark
  | PlotRuleYMark
  | PlotRuleXMark
  | PlotDifferenceYMark
  | PlotTextMark;

/**
 * Synthetic column name carrying each row's end-of-bucket instant, for the
 * marks the over-time rewrite draws between explicit edges rather than from a
 * numeric `interval`: every heatmap (where `rectX` + numeric `interval` on a
 * utc scale inflates the domain to centuries) and any rect whose buckets are a
 * week or coarser (where Plot's epoch-multiple flooring disagrees with the
 * calendar grid the query bucketed on).
 */
export const BUCKET_END = '__bucket_end';

/**
 * Synthetic column name carrying a shifted result's time axis re-based onto the
 * ambient window, so a `previous_period` series overlays the current one. The
 * lowering derives it (and rebinds the mark's axis channel to it) only for a
 * table whose {@link import("../../../../../time/time_context.ts").TimeContext}
 * reports a shift; an unshifted mark binds its axis column directly.
 */
export const TIMESTAMP_ALIGNED = '_ts_aligned';

/**
 * Mark types that draw a grid of cells whose **measure is the colour channel**,
 * not a positional one — so they carry no value series to read at a cursor, and
 * are read out cell-wise instead. (`heatmap` is the over-time rewrite of `cell`.)
 */
export const GRID_MARK_TYPES: ReadonlySet<ElementMarkType> = new Set(['cell', 'heatmap']);

/**
 * The mark a band axis anchored to its bars (`axis: 'bars'`) writes its labels
 * on. Horizontal only: a bar's *value end* is where a label goes, and only a
 * `barX` has one running along the axis the labels would otherwise occupy.
 */
export const BARS_AXIS_MARK_TYPE: ElementMarkType = 'barX';

/**
 * Mark types whose primary color channel is `fill` (filled shapes:
 * areas, bars, rects, dots). All other marks (lines, rules,
 * differenceY) are stroke-coloured.
 */
export const FILL_COLOR_MARK_TYPES: ReadonlySet<ElementMarkType> = new Set([
  'areaX',
  'areaY',
  'barX',
  'barY',
  'cell',
  'dot',
  'heatmap',
  'rect',
  'rectX',
  'rectY',
]);

/**
 * Mark types Plot stacks along their value axis: it applies `stackY` / `stackX`
 * implicitly when the value channel is given without explicit edges, so several
 * series sharing a domain position sit on one another rather than overlapping.
 * Lines and dots don't stack; nor does a `rect`, whose value spans authored
 * edges (`rectX` / `rectY` take a single value channel, so they do).
 */
export const STACKING_MARK_TYPES: ReadonlySet<ElementMarkType> = new Set([
  'areaX',
  'areaY',
  'barX',
  'barY',
  'rectX',
  'rectY',
]);

/**
 * The positional axis Plot interpolates a path mark along, per mark type — the
 * axis whose rows have to be sorted (Plot connects a path's points in **data
 * order**) and the one a `curve` smooths over.
 *
 * The plain `line` is absent on purpose: its x and y are both free (a connected
 * scatterplot traces its own order), so it has no domain axis to sort by.
 */
const PATH_MARK_DOMAIN_AXES: Partial<Record<ElementMarkType, 'x' | 'y'>> = {
  areaY: 'x',
  lineY: 'x',
  differenceY: 'x',
  areaX: 'y',
  lineX: 'y',
};

/** The axis {@link PATH_MARK_DOMAIN_AXES} interpolates a path mark along, if it is one. */
export function pathMarkDomainAxis(type: ElementMarkType): 'x' | 'y' | undefined {
  return PATH_MARK_DOMAIN_AXES[type];
}

/**
 * The positional axes an element mark pins to a **band** scale. Plot declares
 * `type: 'band'` on these channels (a bar's category axis, a cell's two axes),
 * and reconciling them against any other scale type throws `scale incompatible
 * with channel` from deep inside `Plot.plot`. The scale lowering reads this so
 * the axis type it emits can never contradict the mark it emits alongside.
 *
 * `heatmap` always carries a bucket `interval` (`rewriteOverTimeMark` only
 * produces it there), so it renders as a continuous `rectX` — band on the series
 * axis only. The rect family spans explicit edges and pins nothing; lines,
 * areas, rules and dots accept any positional scale.
 */
const ELEMENT_MARK_BAND_AXES: Partial<Record<ElementMarkType, readonly ('x' | 'y')[]>> = {
  barX: ['y'],
  barY: ['x'],
  cell: ['x', 'y'],
  heatmap: ['y'],
};

const NO_BAND_AXES: readonly ('x' | 'y')[] = [];

/** The positional axes {@link ELEMENT_MARK_BAND_AXES} pins to `band` for a mark. */
export function elementMarkBandAxes(type: ElementMarkType): readonly ('x' | 'y')[] {
  return ELEMENT_MARK_BAND_AXES[type] ?? NO_BAND_AXES;
}

/** Union of every authored mark-option field name across the mark variants. */
type AuthoredMarkOptionKey =
  | keyof PlotMarkStyleOptions
  | keyof PlotRectStyleOptions
  | keyof PlotDifferenceYMarkProps
  | keyof PlotRuleXMarkProps;

/**
 * Authored snake_case mark-option fields whose name differs from Observable
 * Plot's camelCase option name. `toPlotMark` renames these back to Plot's
 * names at the render boundary, so the authored surface is uniformly
 * snake_case while Plot still receives the names its API expects.
 *
 * The `satisfies Partial<Record<AuthoredMarkOptionKey, ...>>` makes every key
 * compile-time-checked against the real authored fields: renaming a field in
 * the mark schemas without updating this table (or a typo here) fails the build.
 */
export const PLOT_OPTION_RENAMES = {
  fill_opacity: 'fillOpacity',
  stroke_opacity: 'strokeOpacity',
  stroke_width: 'strokeWidth',
  stroke_dasharray: 'strokeDasharray',
  border_radius: 'rx',
  positive_fill: 'positiveFill',
  negative_fill: 'negativeFill',
} as const satisfies Partial<Record<AuthoredMarkOptionKey, string>>;

export type AuthoredPlotOptionKey = keyof typeof PLOT_OPTION_RENAMES;

export type ElementMarkType = Keys<ElementMark>;
