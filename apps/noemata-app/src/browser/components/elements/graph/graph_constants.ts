import type { GraphChipSize } from '@noemata/frames-schema/blocks/nodes/blocks/graph/graph_schema.ts';

export const GRAPH_NODE_DIAMETER = 48;

/** Shared focus+context dimming transition (Chakra `fast` / `ease-out` tokens). */
export const OPACITY_TRANSITION =
  'opacity var(--chakra-durations-fast) var(--chakra-easings-ease-out)';

/** Opacity of the vertices and edges outside the hovered vertex's neighbourhood. */
export const DIMMED_NODE_OPACITY = 0.35;
export const DIMMED_EDGE_OPACITY = 0.2;

/** Layout cell for a circle node — leaves room for the label below the ring. */
export const CIRCLE_NODE_SIZE = {
  width: GRAPH_NODE_DIAMETER + 40,
  height: GRAPH_NODE_DIAMETER + 24,
};

/**
 * Chip dimensions and the gaps used to lay out the graph.
 */
export interface ChipMetrics {
  width: number;
  height: number;
  /** Space between layers (along the flow direction). */
  layerGap: number;
  /** Space between nodes within a layer. */
  nodeGap: number;
  fontSize: 'sm' | 'xs';
}

/**
 * Chip sizes by authored `chip_size`, from largest to smallest. Each size leaves room
 * for the icon and a service name.
 */
export const CHIP_SIZES: Record<GraphChipSize, ChipMetrics> = {
  lg: { width: 176, height: 48, layerGap: 88, nodeGap: 36, fontSize: 'sm' },
  md: { width: 144, height: 40, layerGap: 64, nodeGap: 24, fontSize: 'xs' },
  sm: { width: 144, height: 32, layerGap: 56, nodeGap: 20, fontSize: 'xs' },
  xs: { width: 144, height: 24, layerGap: 40, nodeGap: 12, fontSize: 'xs' },
};

/** Chip size of a graph that does not set `chip_size`. */
export const DEFAULT_CHIP_SIZE: GraphChipSize = 'lg';

/** ReactFlow node type for a group box. */
export const GROUP_NODE_TYPE = 'graphGroup';

/** Class on the ReactFlow wrapper of every vertex, which hover dimming selects. */
export const VERTEX_CLASS = 'graph-vertex';

/**
 * Padding in pixels between a group box and its vertices. The top padding
 * reserves space for the group label.
 */
export const GROUP_PADDING = { top: 28, side: 12 } as const;

/** Room in px kept clear around the graph when the viewport fits it. */
export const FIT_PADDING = 8;

/** Chip height the edge stroke and arrowhead sizes are designed for. */
export const REFERENCE_CHIP_HEIGHT = 48;

/** Stroke width of an edge with no weight, at the reference chip height. */
export const DEFAULT_STROKE_WIDTH = 1.5;
