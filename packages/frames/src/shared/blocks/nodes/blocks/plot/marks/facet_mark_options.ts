import type { ChannelSpec } from '@noemata/frames-schema/blocks/nodes/blocks/channel/channel.ts';

/**
 * Facet channels — Plot partitions the frame into one band per value. Kept off
 * {@link import('./xy_mark_options.ts').PlotXYMarkOptions} so only the marks
 * with a faceted form (bars, lines, areas) pick them up.
 */
export interface PlotFacetMarkOptions {
  fx?: ChannelSpec;
  fy?: ChannelSpec;
}
