import { Box, Flex } from '@chakra-ui/react';
import {
  Background,
  BackgroundVariant,
  MarkerType,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge as RFEdge,
  type Node as RFNode,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type {
  ComponentElement,
  ComponentProps,
} from '@noemata/frames/browser/components/component.ts';
import type { ElementGraph } from '@noemata/frames/shared/blocks/nodes/blocks/graph/graph_element.ts';
import type {
  GraphDirection,
  GraphNodeStyle,
} from '@noemata/frames-schema/blocks/nodes/blocks/graph/graph_schema.ts';
import { useColorMode } from '../../../ui/color_mode/use_color_mode.ts';
import { resolveEdgeColor } from '../util/resolve_color_token.ts';
import { BODY_SIZING } from '../util/body_sizing.ts';
import { FloatingCard } from '../util/floating_card.tsx';
import { GraphChipNodeComponent } from './graph_chip_node.tsx';
import {
  CHIP_SIZES,
  CIRCLE_NODE_SIZE,
  DEFAULT_CHIP_SIZE,
  DEFAULT_STROKE_WIDTH,
  FIT_PADDING,
  GROUP_NODE_TYPE,
  VERTEX_CLASS,
  OPACITY_TRANSITION,
  REFERENCE_CHIP_HEIGHT,
} from './graph_constants.ts';
import { dimmingCss } from './graph_dimming.ts';
import { GraphEdgeComponent, type GraphEdgeData } from './graph_edge.tsx';
import { GraphGroupNodeComponent, type GraphGroupData } from './graph_group_node.tsx';
import { computeLayout, type LayoutResult } from './graph_layout.ts';
import { GraphNodeComponent, type GraphNodeData } from './graph_node.tsx';
import { reuseUnchanged, sameEdge, sameNode } from './graph_reuse.ts';

const nodeTypes = {
  chip: GraphChipNodeComponent,
  circle: GraphNodeComponent,
  [GROUP_NODE_TYPE]: GraphGroupNodeComponent,
};
const edgeTypes = { graph: GraphEdgeComponent };
const PRO_OPTIONS = { hideAttribution: true } as const;
/** Fades the vertices and edges that {@link dimmingCss} dims, and back. */
const DIMMING_TRANSITION = {
  '& .react-flow__node, & .react-flow__edge': { transition: OPACITY_TRANSITION },
} as const;

/** Handle positions for each flow direction, so edges meet nodes on the right side. */
function handlePositions(direction: GraphDirection): { source: Position; target: Position } {
  switch (direction) {
    case 'RIGHT':
      return { source: Position.Right, target: Position.Left };
    case 'LEFT':
      return { source: Position.Left, target: Position.Right };
    case 'UP':
      return { source: Position.Top, target: Position.Bottom };
    case 'DOWN':
      return { source: Position.Bottom, target: Position.Top };
  }
}
/**
 * Keep the canvas transparent so it inherits the surrounding surface (the
 * panel's `bg.panel`, a grid cell, or the page) in both light and dark.
 * ReactFlow's dark theme otherwise paints an opaque `#141414` that reads
 * slightly _lighter_ than `bg.panel`; light mode already defaults to
 * transparent. The `<Background>` layer below is made transparent too — the
 * dots are drawn on top of it in the `border` color. The `colorMode` prop on
 * `ReactFlow` keeps its `.light`/`.dark` class aligned with Chakra's for the
 * rest of its internals.
 */
const REACT_FLOW_STYLE = { background: 'transparent' } as const;
const GROUP_NODE_STYLE = { pointerEvents: 'none' } as const;
/** A graph vertex or a group box drawn behind its vertices. */
type VertexFlowNode = RFNode<GraphNodeData, GraphNodeStyle>;
type GroupFlowNode = RFNode<GraphGroupData, typeof GROUP_NODE_TYPE>;
type GraphFlowNode = VertexFlowNode | GroupFlowNode;
const EMPTY_NODES: GraphFlowNode[] = [];
const EMPTY_EDGES: RFEdge<GraphEdgeData>[] = [];

/**
 * Inner graph component — requires a `ReactFlowProvider` ancestor.
 *
 * Computes an ELK layout from the node/edge data, maps it to ReactFlow
 * nodes, and applies hover-based dimming for focus+context interaction.
 */
function GraphInner(props: ComponentProps<ElementGraph['@element/graph']>) {
  const {
    nodes,
    edges,
    layout,
    onNodeClick,
    nodeAriaHasPopup,
    onGroupClick,
    groupAriaHasPopup,
    children,
  } = props;
  const { fitView } = useReactFlow();
  const { colorMode } = useColorMode();
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [layoutReady, setLayoutReady] = useState(false);
  const fitViewDone = useRef(false);
  const [tooltip, setTooltip] = useState<{
    x: number;
    y: number;
    content: React.ReactNode;
  } | null>(null);

  const algorithm = layout?.algorithm ?? 'layered';
  const nodeStyle = layout?.nodeStyle ?? 'chip';
  const direction = layout?.direction ?? 'DOWN';
  const chipSize = layout?.chipSize ?? DEFAULT_CHIP_SIZE;
  // Trees read best as orthogonal elbows; layered/force flow as smooth curves.
  const edgeType = algorithm === 'tree' ? 'smoothstep' : 'bezier';

  /**
   * Adjacency map for hover highlight. For each node, stores the set
   * of directly connected nodes (both directions).
   */
  const adjacency = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const edge of edges) {
      if (!nodes.has(edge.from) || !nodes.has(edge.to)) {
        continue;
      }
      if (!map.has(edge.from)) {
        map.set(edge.from, new Set());
      }
      if (!map.has(edge.to)) {
        map.set(edge.to, new Set());
      }
      map.get(edge.from)!.add(edge.to);
      map.get(edge.to)!.add(edge.from);
    }
    return map;
  }, [edges, nodes]);

  /** IDs of the hovered node + its direct neighbors, or null when idle. */
  const connectedIds = useMemo(() => {
    if (!hoveredNodeId) {
      return null;
    }
    const set = new Set<string>([hoveredNodeId]);
    const neighbors = adjacency.get(hoveredNodeId);
    if (neighbors) {
      for (const n of neighbors) {
        set.add(n);
      }
    }
    return set;
  }, [hoveredNodeId, adjacency]);

  const [baseNodes, setBaseNodes] = useState<GraphFlowNode[]>(EMPTY_NODES);
  const [baseEdges, setBaseEdges] = useState<RFEdge<GraphEdgeData>[]>(EMPTY_EDGES);
  const layoutCache = useRef<{ key: string; result: LayoutResult } | null>(null);

  /**
   * Run ELK layout whenever nodes/edges/layout change. Produces
   * positioned ReactFlow nodes and edges stored as base state.
   */
  /**
   * Weight → stroke width. Widths scale with the square root of the weight
   * (call volumes span orders of magnitude; sqrt keeps hot paths readable
   * without flattening the tail), normalised against the heaviest edge into
   * [1, 3.5] px. Weightless edges keep the 1.5 px default.
   */
  const maxEdgeWeight = useMemo(() => {
    let max = 0;
    for (const e of edges) {
      if (e.weight !== undefined && e.weight > max) {
        max = e.weight;
      }
    }
    return max;
  }, [edges]);

  const groupsClickable = onGroupClick !== undefined;

  useEffect(() => {
    const validNodeIds = [...nodes.keys()];
    const vertices = [...nodes].map(([id, node]) => ({ id, group: node.group }));
    const validEdges = edges.filter((e) => nodes.has(e.from) && nodes.has(e.to));

    if (validNodeIds.length === 0) {
      queueMicrotask(() => {
        setBaseNodes(EMPTY_NODES);
        setBaseEdges(EMPTY_EDGES);
        setLayoutReady(true);
      });
      return;
    }

    let cancelled = false;

    const { source: sourcePosition, target: targetPosition } = handlePositions(direction);
    const chip = nodeStyle === 'chip' ? CHIP_SIZES[chipSize] : null;

    // Positions depend on the graph's shape and layout options, not on the data
    // it carries (titles, colours, weights), so a refresh with the same shape
    // reuses the last layout instead of running ELK again.
    const layoutKey = JSON.stringify([
      algorithm,
      direction,
      nodeStyle,
      chipSize,
      vertices,
      validEdges.map((e) => [e.from, e.to]),
    ]);
    const cached = layoutCache.current?.key === layoutKey ? layoutCache.current.result : null;
    const laidOut =
      cached !== null
        ? Promise.resolve(cached)
        : computeLayout(
            vertices,
            validEdges,
            layout ?? {},
            chip ?? CIRCLE_NODE_SIZE,
            chip ?? undefined,
          ).then((result) => {
            layoutCache.current = { key: layoutKey, result };
            return result;
          });

    laidOut.then((result) => {
      if (cancelled) {
        return;
      }

      // Group boxes precede edges and vertices in draw order.
      const groupNodes = result.groups.map((group): GroupFlowNode => ({
        id: group.id,
        type: GROUP_NODE_TYPE,
        position: { x: group.x, y: group.y },
        zIndex: -1,
        selectable: false,
        draggable: false,
        focusable: false,
        // Pointer events pass through the box to preserve canvas hover and panning.
        // A clickable caption handles its own pointer events.
        style: GROUP_NODE_STYLE,
        data: {
          label: group.label,
          width: group.width,
          height: group.height,
          ...(groupsClickable && {
            clickable: true,
            ariaHasPopup: groupAriaHasPopup === true ? 'true' : groupAriaHasPopup,
          }),
        },
      }));
      const vertexNodes = validNodeIds.map((id): VertexFlowNode => {
        const node = nodes.get(id)!;
        const pos = result.positions.get(id) ?? { x: 0, y: 0 };
        return {
          id,
          type: nodeStyle,
          className: VERTEX_CLASS,
          position: pos,
          sourcePosition,
          targetPosition,
          data: {
            title: node.title,
            iconType: node.iconType,
            color: node.color,
            clickable: node.clickable,
            ariaHasPopup: nodeAriaHasPopup === true ? 'true' : nodeAriaHasPopup,
            chipSize,
          } satisfies GraphNodeData,
        };
      });
      setBaseNodes((prev) => reuseUnchanged(prev, [...groupNodes, ...vertexNodes], sameNode));

      // Strokes and arrowheads shrink with the chips, so small chips do not
      // carry the weight sized for large ones.
      const edgeScale = chip ? chip.height / REFERENCE_CHIP_HEIGHT : 1;
      const arrowSize = Math.max(7, Math.round(14 * edgeScale));

      const nextEdges = validEdges.map((e, i) => ({
        id: `e-${e.from}-${e.to}-${i}`,
        source: e.from,
        target: e.to,
        type: 'graph',
        markerEnd: {
          type: MarkerType.ArrowClosed,
          width: arrowSize,
          height: arrowSize,
          color: resolveEdgeColor(e.color),
        },
        data: {
          color: e.color,
          edgeType,
          strokeWidth: Math.max(
            1,
            (e.weight !== undefined && e.weight > 0 && maxEdgeWeight > 0
              ? 1 + 2.5 * Math.sqrt(e.weight / maxEdgeWeight)
              : DEFAULT_STROKE_WIDTH) * edgeScale,
          ),
        } satisfies GraphEdgeData,
      }));
      setBaseEdges((prev) => reuseUnchanged(prev, nextEdges, sameEdge));

      setLayoutReady(true);
      // A refresh that kept the layout also keeps the viewport where the user left it.
      if (cached === null) {
        fitViewDone.current = false;
      }
    });

    return () => {
      cancelled = true;
    };
  }, [
    nodes,
    edges,
    layout,
    algorithm,
    edgeType,
    nodeStyle,
    direction,
    chipSize,
    maxEdgeWeight,
    nodeAriaHasPopup,
    groupsClickable,
    groupAriaHasPopup,
  ]);

  /**
   * Hovering a vertex dims every vertex and edge outside its neighbourhood
   * (focus + context) with a stylesheet rule, so the ReactFlow elements are not
   * rendered again.
   */
  const scope = `graph-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const dimStyles = useMemo(() => {
    if (!connectedIds) {
      return null;
    }
    const litEdgeIds = baseEdges
      .filter((e) => connectedIds.has(e.source) && connectedIds.has(e.target))
      .map((e) => e.id);
    return dimmingCss(scope, connectedIds, litEdgeIds);
  }, [connectedIds, baseEdges, scope]);

  /** Fit viewport once after layout completes. */
  useEffect(() => {
    if (layoutReady && baseNodes.length > 0 && !fitViewDone.current) {
      const timeout = setTimeout(() => {
        // Instant: an animated fit renders the viewport on every frame for 300 ms.
        fitView({ padding: `${FIT_PADDING}px`, minZoom: 0.5, maxZoom: 1, duration: 0 });
        fitViewDone.current = true;
      }, 50);
      return () => clearTimeout(timeout);
    }
  }, [layoutReady, baseNodes, fitView]);

  const handleNodeClick = useCallback(
    (_event: React.MouseEvent, rfNode: GraphFlowNode) => {
      // Only a group's caption takes pointer events, so a group click is a caption click.
      if (rfNode.type === GROUP_NODE_TYPE) {
        onGroupClick?.(rfNode.data.label);
        return;
      }
      const node = nodes.get(rfNode.id);
      if (node?.clickable && onNodeClick) {
        onNodeClick(rfNode.id);
      }
    },
    [nodes, onNodeClick, onGroupClick],
  );

  const handleNodeMouseEnter = useCallback(
    (_event: React.MouseEvent, rfNode: GraphFlowNode) => {
      // Hovering a group caption leaves the vertices undimmed.
      if (nodes.has(rfNode.id)) {
        setHoveredNodeId(rfNode.id);
      }
    },
    [nodes],
  );

  const handleNodeMouseLeave = useCallback(() => {
    setHoveredNodeId(null);
    setTooltip(null);
  }, []);

  /**
   * Tooltip positioning: tracks mouse movement and shows a tooltip
   * when hovering a node that has tooltip content. Uses a ref to
   * avoid re-subscribing the global listener on every hover change.
   */
  const containerRef = useRef<HTMLDivElement>(null);
  const hoveredNodeRef = useRef<string | null>(null);

  useEffect(() => {
    hoveredNodeRef.current = hoveredNodeId;
  }, [hoveredNodeId]);

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      const id = hoveredNodeRef.current;
      if (!id) {
        return;
      }
      const node = nodes.get(id);
      if (!node?.tooltip) {
        setTooltip(null);
        return;
      }
      const container = containerRef.current;
      if (!container) {
        return;
      }
      const rect = container.getBoundingClientRect();
      setTooltip({
        x: e.clientX - rect.left + 12,
        y: e.clientY - rect.top + 12,
        content: node.tooltip,
      });
    };

    window.addEventListener('mousemove', handleMouseMove);
    return () => window.removeEventListener('mousemove', handleMouseMove);
  }, [nodes]);

  if (children?.empty) {
    return (
      <Flex direction="column" w="100%" h="100%">
        <Box {...BODY_SIZING.graph}>{children.empty}</Box>
      </Flex>
    );
  }

  return (
    <Flex direction="column" w="100%" h="100%">
      <Box ref={containerRef} {...BODY_SIZING.graph} position="relative">
        {/*
          ReactFlow measures its own root element, and a percentage height
          resolves to 0 against a flex ancestor whose own height is indefinite.
          An absolutely-positioned wrapper with `inset: 0` fills the box above
          as a definite one, giving ReactFlow a real height to render into — the
          approach the plot component uses for its SVG. It also keeps the graph
          from contributing intrinsic height to the box it is measured against.
        */}
        <Box position="absolute" inset="0" className={scope} css={DIMMING_TRANSITION}>
          {dimStyles && <style>{dimStyles}</style>}
          <ReactFlow
            nodes={baseNodes}
            edges={baseEdges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onNodeClick={handleNodeClick}
            onNodeMouseEnter={handleNodeMouseEnter}
            onNodeMouseLeave={handleNodeMouseLeave}
            fitView
            proOptions={PRO_OPTIONS}
            minZoom={0.1}
            maxZoom={3}
            colorMode={colorMode}
            style={REACT_FLOW_STYLE}
          >
            <Background
              variant={BackgroundVariant.Dots}
              gap={24}
              size={1}
              bgColor="transparent"
              color="var(--chakra-colors-border)"
            />
          </ReactFlow>
        </Box>
        {tooltip && (
          <FloatingCard position={{ x: tooltip.x, y: tooltip.y }}>{tooltip.content}</FloatingCard>
        )}
        {/* Triggerable surfaces for vertices and groups portal their content here. */}
        <div hidden>
          {children?.detail}
          {children?.groupDetail}
        </div>
      </Box>
    </Flex>
  );
}

export const GraphComponent: ComponentElement<ElementGraph> = (props) => {
  return (
    <ReactFlowProvider>
      <GraphInner {...props} />
    </ReactFlowProvider>
  );
};
