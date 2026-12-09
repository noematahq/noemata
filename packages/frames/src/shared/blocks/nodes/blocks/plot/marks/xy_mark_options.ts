import type { ExpressibleDataTable } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import type { ChannelSpec } from '@noemata/frames-schema/blocks/nodes/blocks/channel/channel.ts';

export interface PlotXYMarkOptions {
  /** Per-mark data source override. Resolves to Table. */
  from?: ExpressibleDataTable;
  x?: ChannelSpec;
  y?: ChannelSpec;
  z?: ChannelSpec;
  label?: string;
  /**
   * Bucket width for marks that quantise a continuous axis (e.g.
   * `rectY` over time). Plot accepts a number (in scale units —
   * milliseconds for `utc`) or a named interval like `'hour'`.
   */
  interval?: number | string;
  /**
   * Per-row tooltip metadata for a mark whose channels are one-dimensional —
   * an event on the x-axis (a rule at a single instant, a rect spanning
   * `[x1, x2]`). Names columns to read at the hovered row's index; the
   * crosshair overlay reads them alongside the series it already picks up
   * from ordinary (x, y) marks.
   *
   * The bag is metadata (Plot never sees it); {@link toPlotMark} strips it
   * before handing options to the mark constructor. A mark that carries an
   * ordinary y-channel — an event on the plot ground — participates in the
   * crosshair through {@link extractPlotSeries}; this bag is the addition
   * for the event-shape marks that don't fit that pattern.
   */
  tooltip?: PlotMarkTooltip;
}

/** {@link PlotXYMarkOptions.tooltip} */
interface PlotMarkTooltip {
  /** Column name whose value labels the row in the tooltip card. */
  label?: string;
  /** Column name whose value fills the right-hand detail slot in the tooltip card. */
  detail?: string;
}
