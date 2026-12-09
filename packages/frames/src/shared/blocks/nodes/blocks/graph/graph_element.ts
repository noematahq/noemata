import type React from 'react';
import type { Node } from '@noemata/frames/shared/blocks/nodes/blocks/index.ts';
import type { IconType } from '@noemata/frames-schema/blocks/nodes/blocks/icon/icon_schema.ts';
import type { ElementEmpty } from '@noemata/frames/shared/blocks/nodes/blocks/viz_empty_element.ts';
import type {
  GraphLayoutConfig,
  GraphLayoutAlgorithm,
  GraphDirection,
  GraphNodeStyle,
  GraphChipSize,
} from '@noemata/frames-schema/blocks/nodes/blocks/graph/graph_schema.ts';
import type { TriggerableAriaHasPopup } from '@noemata/frames-schema/blocks/nodes/triggerable.ts';
import type { BackgroundColor } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';

/** {@link GraphLayoutConfig} as the component receives it — runtime camelCase. */
export interface ElementGraphLayout {
  algorithm?: GraphLayoutAlgorithm;
  direction?: GraphDirection;
  nodeStyle?: GraphNodeStyle;
  chipSize?: GraphChipSize;
}

export interface ElementGraphInput {
  edges: GraphEdge[];
  nodes: Map<string, GraphNode>;
  layout?: ElementGraphLayout;
  /** Called with the clicked vertex's id. Only present when `click` was supplied. */
  onNodeClick?: (nodeId: string) => void;
  /** ARIA `aria-haspopup` advertised on clickable vertices. */
  nodeAriaHasPopup?: GraphNodeAriaHasPopup;
  /** Called with the label when a group caption is clicked. */
  onGroupClick?: (group: string) => void;
  /** ARIA `aria-haspopup` advertised on clickable group captions. */
  groupAriaHasPopup?: TriggerableAriaHasPopup;
  children?: {
    /**
     * The block's empty state, present exactly when its result is empty — see
     * {@link ElementEmptyInput}, whose presence is the verdict. Render it in the
     * box the chart would have filled.
     */
    empty?: ElementEmpty;
    /**
     * The vertex-scoped triggerable surface (e.g. a drawer) when a vertex is
     * selected. The triggerable's component portals itself; the graph just
     * keeps it mounted while present.
     */
    detail: Node | null;
    /** Triggerable content for the active group caption. */
    groupDetail: Node | null;
  };
}

export type ElementGraph = {
  '@element/graph': ElementGraphInput;
};

export interface GraphEdge {
  from: string;
  to: string;
  color?: BackgroundColor;
  /** Raw edge weight; the component normalises weights into stroke widths. */
  weight?: number;
}

export interface GraphNode {
  title: string;
  /** Icon name for the vertex glyph, from `nodes.icon`. */
  iconType?: IconType;
  /** Background tone for the vertex's stripe and glyph, from `nodes.color`. */
  color?: BackgroundColor;
  /** Group label from `nodes.group`, when the vertex belongs to a group. */
  group?: string;
  tooltip?: React.ReactNode;
  /** Whether clicking this vertex activates the block's `click` triggerable. */
  clickable?: boolean;
}

/**
 * `aria-haspopup` value the graph advertises on each clickable vertex,
 * derived from the `click` triggerable's kind. Only present when `click`
 * was supplied.
 */
type GraphNodeAriaHasPopup = TriggerableAriaHasPopup;

/** Map the authored layout onto the element's prop names. */
export function toElementGraphLayout(layout: GraphLayoutConfig): ElementGraphLayout {
  const { node_style, chip_size, ...rest } = layout;
  return {
    ...rest,
    ...(node_style !== undefined && { nodeStyle: node_style }),
    ...(chip_size !== undefined && { chipSize: chip_size }),
  };
}
