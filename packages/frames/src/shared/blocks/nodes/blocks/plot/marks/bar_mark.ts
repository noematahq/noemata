import type { ChannelSpec } from '@noemata/frames-schema/blocks/nodes/blocks/channel/channel.ts';
import type { PlotFacetMarkOptions } from './facet_mark_options.ts';
import type { PlotMarkStyleOptions, PlotRectStyleOptions } from './mark_style_options.ts';
import type { PlotXYMarkOptions } from './xy_mark_options.ts';

interface PlotBarXMarkProps
  extends PlotXYMarkOptions, PlotMarkStyleOptions, PlotRectStyleOptions, PlotFacetMarkOptions {
  x1?: ChannelSpec;
  x2?: ChannelSpec;
}

export type PlotBarXMark = {
  barX: PlotBarXMarkProps;
};

interface PlotBarYMarkProps
  extends PlotXYMarkOptions, PlotMarkStyleOptions, PlotRectStyleOptions, PlotFacetMarkOptions {
  y1?: ChannelSpec;
  y2?: ChannelSpec;
}

export type PlotBarYMark = {
  barY: PlotBarYMarkProps;
};
