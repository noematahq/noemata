import type { HierarchyNode } from '@noemata/frames/shared/blocks/nodes/blocks/hierarchy/hierarchy_node.ts';
import type { ElementEmpty } from '@noemata/frames/shared/blocks/nodes/blocks/viz_empty_element.ts';
import type { Format } from '@noemata/format/format.ts';
import type { ResolvedHierarchyColorScale } from '@noemata/frames-schema/blocks/nodes/blocks/hierarchy/hierarchy_color_scale.ts';

/**
 * Input for `@element/arc`, the radial renderer shared by every arc shape.
 * Takes a {@link HierarchyNode} root (depth 1 for pie/donut, deeper for
 * sunburst) and renders one ring per level via `d3.partition`.
 */
interface ElementArcInput {
  root: HierarchyNode;
  children?: {
    /**
     * The block's empty state, present exactly when its result is empty — see
     * {@link ElementEmptyInput}, whose presence is the verdict. Render it in the
     * box the chart would have filled.
     */
    empty?: ElementEmpty;
  };
  /** Inner-radius ratio in `[0, 1)`; `0` is a full pie. */
  innerRadius: number;
  colorScale?: ResolvedHierarchyColorScale;
  /** Set when the author supplied an explicit `color` column. */
  hasColorColumn: boolean;
  valueFormat?: Format;
  colorFormat?: Format;
}

export type ElementArc = {
  '@element/arc': ElementArcInput;
};
