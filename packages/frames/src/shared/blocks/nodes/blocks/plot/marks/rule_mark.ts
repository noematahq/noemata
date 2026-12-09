import type { ChannelSpec } from '@noemata/frames-schema/blocks/nodes/blocks/channel/channel.ts';
import type { PlotMarkStyleOptions } from './mark_style_options.ts';
import type { PlotXYMarkOptions } from './xy_mark_options.ts';

/** Vertical rule positioned at `x`, with optional `y1`/`y2` extent. */
export interface PlotRuleXMarkProps extends PlotXYMarkOptions, PlotMarkStyleOptions {
  y1?: ChannelSpec;
  y2?: ChannelSpec;
  stroke_dasharray?: string;
}

/** Horizontal rule positioned at `y`, with optional `x1`/`x2` extent. */
interface PlotRuleYMarkProps extends PlotXYMarkOptions, PlotMarkStyleOptions {
  x1?: ChannelSpec;
  x2?: ChannelSpec;
  stroke_dasharray?: string;
}

export type PlotRuleXMark = {
  ruleX: PlotRuleXMarkProps;
};

export type PlotRuleYMark = {
  ruleY: PlotRuleYMarkProps;
};
