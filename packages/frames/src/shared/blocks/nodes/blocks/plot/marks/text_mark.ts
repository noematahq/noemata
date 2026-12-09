import type { ChannelSpec } from '@noemata/frames-schema/blocks/nodes/blocks/channel/channel.ts';
import type { PlotMarkStyleOptions } from './mark_style_options.ts';
import type { PlotXYMarkOptions } from './xy_mark_options.ts';

/**
 * A short text label positioned in the plot. Bound to the same x/y scales as
 * every other mark, with optional pixel offsets (`dx`, `dy`) and a
 * `frameAnchor` for laying out near a frame edge without picking up an
 * x-scale entry when only y is bound (or the other way round).
 *
 * Threshold annotations use it for the in-frame caption at each rule's y.
 */
interface PlotTextMarkProps extends PlotXYMarkOptions, PlotMarkStyleOptions {
  /** The text to render. Column name for a per-row label, `{ literal }` for a constant. */
  text?: ChannelSpec;
  /** Anchor point in the frame (e.g. `'right'` places the text at the right edge). */
  frameAnchor?: string;
  /** Pixel-space horizontal offset applied after positioning. */
  dx?: number;
  /** Pixel-space vertical offset applied after positioning. */
  dy?: number;
  fontSize?: number | string;
  fontWeight?: number | string;
  text_anchor?: 'start' | 'middle' | 'end';
}

export type PlotTextMark = {
  text: PlotTextMarkProps;
};
