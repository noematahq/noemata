import type { ChannelSpec } from '@noemata/frames-schema/blocks/nodes/blocks/channel/channel.ts';

export interface PlotMarkStyleOptions {
  fill?: ChannelSpec;
  fill_opacity?: ChannelSpec;
  stroke?: ChannelSpec;
  stroke_opacity?: ChannelSpec;
  stroke_width?: ChannelSpec;
  opacity?: ChannelSpec;
}

/**
 * Styling only the rect-family marks (`bar` / `cell` / `rect` / `rectX` /
 * `rectY` / `heatmap`) support — a corner radius and a per-cell px gutter.
 * Kept off {@link PlotMarkStyleOptions} so lines / dots / rules can't author
 * options that would be no-ops (or, for `rx` on a dot, actively wrong).
 */
export interface PlotRectStyleOptions {
  /** Corner radius in px (→ Plot `rx`). */
  border_radius?: number;
  /** Inset each rect by this many px on every side (a gutter between cells). */
  inset?: number;
}
