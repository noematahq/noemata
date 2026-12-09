import type { ChannelSpec } from '@noemata/frames-schema/blocks/nodes/blocks/channel/channel.ts';
import type { PlotMarkStyleOptions } from './mark_style_options.ts';
import type { PlotXYMarkOptions } from './xy_mark_options.ts';

/**
 * Difference mark — shades the area between a primary and a comparison
 * series, color-coded by sign. See Observable Plot's `differenceY`.
 */
export interface PlotDifferenceYMarkProps extends PlotXYMarkOptions, PlotMarkStyleOptions {
  /** Primary x channel (defaults to `x1`). */
  x2?: ChannelSpec;
  /** Comparison x channel (defaults to `x`). */
  x1?: ChannelSpec;
  /** Primary y channel (defaults to `y1`). */
  y2?: ChannelSpec;
  /** Comparison y channel (defaults to `y`). */
  y1?: ChannelSpec;
  /** Fill when primary > comparison. Defaults to green. */
  positive_fill?: ChannelSpec;
  /** Fill when primary < comparison. Defaults to blue. */
  negative_fill?: ChannelSpec;
}

export type PlotDifferenceYMark = {
  differenceY: PlotDifferenceYMarkProps;
};
