import type { ValueRange } from '@noemata/frames/shared/blocks/runtime/range_filter.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { BrushOptions } from '@noemata/frames-schema/blocks/nodes/blocks/plot/plot_scale.ts';

/**
 * Element output for `@element/crosshair`. `CrosshairComponent` mounts a
 * `CrosshairProvider` carrying these settings around its children.
 *
 * `commitBrush` dispatches a brushed range (data space) to the scope-level
 * target the axis's {@link BrushOptions} names — today only `timerange` (write
 * the global window). Present only when such a target exists in context (a
 * writable timerange binding); absent → the scope commits no brush. Targets
 * scoped to a chart rather than the page — a `filter`, which belongs in the
 * plot's nearest `FilterContext` — are dispatched by the plot itself.
 */
interface ElementCrosshairInput {
  settings: ResolvedCrosshairSettings;
  commitBrush?: (options: BrushOptions, range: ValueRange) => void;
  children: Block;
}

export type ElementCrosshair = {
  '@element/crosshair': ElementCrosshairInput;
};

/** Settings with defaults applied by the reducer. */
export interface ResolvedCrosshairSettings {
  enabled: boolean;
  topN: number;
  brush: boolean;
}
