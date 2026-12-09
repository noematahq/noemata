import type { ChannelSpec } from '@noemata/frames-schema/blocks/nodes/blocks/channel/channel.ts';
import type { PlotMarkStyleOptions } from './mark_style_options.ts';
import type { PlotXYMarkOptions } from './xy_mark_options.ts';

interface PlotDotMarkProps extends PlotXYMarkOptions, PlotMarkStyleOptions {
  r?: ChannelSpec;
  symbol?: ChannelSpec;
  rotate?: ChannelSpec;
}

export type PlotDotMark = {
  dot: PlotDotMarkProps;
};
