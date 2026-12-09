import * as Plot from '@observablehq/plot';

/**
 * Tick-count hint that produces two or three horizontal grid lines in a
 * compact plot.
 */
const COMPACT_GRID_TICKS = 2;

/**
 * Opacity of the baseline. Grid lines use the plot's default stroke at 10%
 * opacity. The baseline uses a higher opacity than the grid lines.
 */
const COMPACT_BASELINE_OPACITY = 0.2;

/**
 * Applies every Plot option that a compact plot overrides: no side margins,
 * axes, labels, or tick marks, plus a baseline and, for continuous y scales,
 * horizontal grid lines. The grid uses the inherited `currentColor`.
 */
export function applyCompactPlotOptions(
  options: Plot.PlotOptions,
  categoricalY: boolean,
): Plot.PlotOptions {
  return {
    ...options,
    marginLeft: 0,
    marginRight: 0,
    axis: false,
    label: null,
    labelArrow: false,
    grid: false,
    // Band scales have one grid line per category; omit them from compact plots.
    y: categoricalY
      ? options.y
      : {
          ...options.y,
          axis: 'left',
          grid: true,
          ticks: COMPACT_GRID_TICKS,
          tickSize: 0,
          tickFormat: () => '',
          label: null,
        },
    marks: [
      Plot.frame({ anchor: 'bottom', strokeOpacity: COMPACT_BASELINE_OPACITY }),
      ...(options.marks ?? []),
    ],
  };
}
