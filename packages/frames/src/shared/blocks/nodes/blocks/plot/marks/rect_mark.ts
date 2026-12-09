import type { ChannelSpec } from '@noemata/frames-schema/blocks/nodes/blocks/channel/channel.ts';
import type { PlotMarkStyleOptions, PlotRectStyleOptions } from './mark_style_options.ts';
import type { PlotXYMarkOptions } from './xy_mark_options.ts';

/**
 * Generic rect. Either explicit extent channels (`x1`/`x2`/`y1`/`y2`), or a
 * single `x`/`y` that a scale `interval` widens to a bucket (e.g. week columns).
 * The px `inset` gutter comes from {@link PlotRectStyleOptions}.
 */
interface PlotRectMarkProps extends PlotXYMarkOptions, PlotMarkStyleOptions, PlotRectStyleOptions {
  y1?: ChannelSpec;
  y2?: ChannelSpec;
  x1?: ChannelSpec;
  x2?: ChannelSpec;
}

/** Horizontal rectangle, stacked across Y axis. */
interface PlotRectXMarkProps extends PlotXYMarkOptions, PlotMarkStyleOptions, PlotRectStyleOptions {
  x1?: ChannelSpec;
  x2?: ChannelSpec;
}

/** Vertical rectangle, stacked across X axis. */
interface PlotRectYMarkProps extends PlotXYMarkOptions, PlotMarkStyleOptions, PlotRectStyleOptions {
  y1?: ChannelSpec;
  y2?: ChannelSpec;
}

export type PlotRectMark = {
  rect: PlotRectMarkProps;
};

export type PlotRectXMark = {
  rectX: PlotRectXMarkProps;
};

export type PlotRectYMark = {
  rectY: PlotRectYMarkProps;
};
