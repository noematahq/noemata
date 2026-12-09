import type { ChannelSpec } from '@noemata/frames-schema/blocks/nodes/blocks/channel/channel.ts';
import type { PlotFacetMarkOptions } from './facet_mark_options.ts';
import type { PlotMarkStyleOptions } from './mark_style_options.ts';
import type { PlotXYMarkOptions } from './xy_mark_options.ts';

/** Horizontal area — fills along the x axis. */
interface PlotAreaXMarkProps extends PlotXYMarkOptions, PlotMarkStyleOptions, PlotFacetMarkOptions {
  x1?: ChannelSpec;
  x2?: ChannelSpec;
  /** The curve interpolation, e.g. 'linear'/'step'/'basis'. */
  curve?: string;
}

/** Vertical area — fills along the y axis. */
interface PlotAreaYMarkProps extends PlotXYMarkOptions, PlotMarkStyleOptions, PlotFacetMarkOptions {
  y1?: ChannelSpec;
  y2?: ChannelSpec;
  /** The curve interpolation, e.g. 'linear'/'step'/'basis'. */
  curve?: string;
}

export type PlotAreaXMark = {
  areaX: PlotAreaXMarkProps;
};

export type PlotAreaYMark = {
  areaY: PlotAreaYMarkProps;
};
