import type { PlotMarkStyleOptions, PlotRectStyleOptions } from './mark_style_options.ts';
import type { PlotXYMarkOptions } from './xy_mark_options.ts';

/**
 * Convenience mark for a 2-D coloured grid whose x is the time bucket. The
 * reducer rewrites it away before render — `Plot` itself never sees a
 * `heatmap`: `to_plot_mark` emits a `rectX` spanning each bucket's start to its
 * end (continuous utc x, band y). A grid over two categorical axes is a `cell`,
 * which is also what an author picks for the strict band-only behaviour.
 */
interface PlotHeatmapMarkProps
  extends PlotXYMarkOptions, PlotMarkStyleOptions, PlotRectStyleOptions {}

export type PlotHeatmapMark = {
  heatmap: PlotHeatmapMarkProps;
};
