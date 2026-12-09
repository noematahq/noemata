import type { HierarchyNode } from '@noemata/frames/shared/blocks/nodes/blocks/hierarchy/hierarchy_node.ts';
import type { ElementEmpty } from '@noemata/frames/shared/blocks/nodes/blocks/viz_empty_element.ts';
import type { Format } from '@noemata/format/format.ts';
import type { ResolvedHierarchyColorScale } from '@noemata/frames-schema/blocks/nodes/blocks/hierarchy/hierarchy_color_scale.ts';

export interface ElementTreemapInput {
  root: HierarchyNode;
  children?: {
    /**
     * The block's empty state, present exactly when its result is empty — see
     * {@link ElementEmptyInput}, whose presence is the verdict. Render it in the
     * box the chart would have filled.
     */
    empty?: ElementEmpty;
  };
  colorScale?: ResolvedHierarchyColorScale;
  /** Set when the user supplied an explicit `color` column. */
  hasColorColumn: boolean;
  valueFormat?: Format;
  colorFormat?: Format;
  onLeafClick?: (node: HierarchyNode) => void;
}

export type ElementTreemap = {
  '@element/treemap': ElementTreemapInput;
};
