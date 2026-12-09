import type { PlotMarkStyleOptions, PlotRectStyleOptions } from './mark_style_options.ts';
import type { PlotXYMarkOptions } from './xy_mark_options.ts';

/**
 * Heatmap-style cell: one rectangle per (x, y) band, coloured by `fill`.
 * Both axes default to band scales; `x` and `y` carry the bucket labels
 * the query already produced.
 */
interface PlotCellMarkProps extends PlotXYMarkOptions, PlotMarkStyleOptions, PlotRectStyleOptions {}

export type PlotCellMark = {
  cell: PlotCellMarkProps;
};
