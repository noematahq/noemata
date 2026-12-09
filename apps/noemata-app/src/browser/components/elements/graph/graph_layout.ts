import ELK, { type ElkNode } from 'elkjs/lib/elk.bundled.js';
import type {
  GraphLayoutAlgorithm,
  GraphDirection,
} from '@noemata/frames-schema/blocks/nodes/blocks/graph/graph_schema.ts';
import { GROUP_PADDING } from './graph_constants.ts';

export interface NodeSize {
  width: number;
  height: number;
}

/** A vertex ID and its optional group label. */
export interface LayoutVertex {
  id: string;
  group?: string;
}

/** A group box position and size in the graph's coordinate system. */
export interface LayoutGroup {
  /** Identifier distinct from every vertex id. */
  id: string;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LayoutResult {
  positions: Map<string, { x: number; y: number }>;
  /** Group boxes, empty unless the `layered` algorithm laid out grouped vertices. */
  groups: LayoutGroup[];
  /** The bounding size of the laid-out graph. */
  size: NodeSize;
}

/** Optional spacing between graph layers and between nodes in a layer. */
export interface LayoutSpacing {
  layerGap: number;
  nodeGap: number;
}

const ELK_ALGORITHMS: Record<GraphLayoutAlgorithm, string> = {
  layered: 'org.eclipse.elk.layered',
  tree: 'org.eclipse.elk.mrtree',
  force: 'org.eclipse.elk.force',
};

const elk = new ELK();

/**
 * Returns a unique layout ID for each group label, avoiding all vertex IDs.
 */
function groupIds(vertices: LayoutVertex[]): Map<string, string> {
  const taken = new Set(vertices.map((v) => v.id));
  const ids = new Map<string, string>();
  for (const { group } of vertices) {
    if (group === undefined || ids.has(group)) {
      continue;
    }
    let id = `group:${group}`;
    for (let n = 1; taken.has(id); n++) {
      id = `group:${group}#${n}`;
    }
    taken.add(id);
    ids.set(group, id);
  }
  return ids;
}

/**
 * Computes vertex positions and group box bounds with ELK.js. The `layered`
 * algorithm places grouped vertices inside compound nodes; `tree` and `force`
 * ignore group labels.
 */
export async function computeLayout(
  vertices: LayoutVertex[],
  edges: Array<{ from: string; to: string }>,
  config: { algorithm?: GraphLayoutAlgorithm; direction?: GraphDirection },
  nodeSize: NodeSize,
  spacing?: LayoutSpacing,
): Promise<LayoutResult> {
  const algorithmKey = config.algorithm ?? 'layered';
  const algorithm = ELK_ALGORITHMS[algorithmKey];
  const direction = config.direction ?? 'DOWN';

  const layoutOptions: Record<string, string> = {
    'elk.algorithm': algorithm,
    'elk.direction': direction,
    'elk.spacing.nodeNode': '60',
    'elk.layered.spacing.nodeNodeBetweenLayers': '80',
    'elk.spacing.edgeNode': '30',
  };

  if (algorithmKey === 'force') {
    layoutOptions['elk.force.iterations'] = '300';
  }

  if (algorithmKey === 'layered') {
    // Tighter in-layer spacing, packed disconnected components, and
    // LINEAR_SEGMENTS placement — keeps fan-out hubs compact and the
    // cross-axis drift (diagonal edges) as low as the data allows.
    layoutOptions['elk.spacing.nodeNode'] = String(spacing?.nodeGap ?? 36);
    layoutOptions['elk.layered.spacing.nodeNodeBetweenLayers'] = String(spacing?.layerGap ?? 90);
    // Reduce the edge spacing with the layer gap, so a small chip does not spread its layers apart.
    const layerGap = spacing?.layerGap ?? 90;
    layoutOptions['elk.layered.spacing.edgeNodeBetweenLayers'] = String(Math.min(30, layerGap / 4));
    layoutOptions['elk.spacing.edgeNode'] = String(Math.min(30, spacing?.nodeGap ?? 30));
    layoutOptions['elk.layered.spacing.edgeEdgeBetweenLayers'] = String(
      Math.max(3, Math.min(10, layerGap / 8)),
    );
    layoutOptions['elk.separateConnectedComponents'] = 'true';
    layoutOptions['elk.spacing.componentComponent'] = '48';
    layoutOptions['elk.layered.crossingMinimization.strategy'] = 'LAYER_SWEEP';
    layoutOptions['elk.layered.nodePlacement.strategy'] = 'LINEAR_SEGMENTS';
    // ReactFlow draws the edges from node to node, so ELK's own routes are never
    // read. Polyline routing skips the orthogonal router, and 3 crossing
    // minimization passes instead of 7 give the same number of crossings on
    // graphs of 100 vertices. Together they take a layout from about 35 to 22 ms.
    layoutOptions['elk.edgeRouting'] = 'POLYLINE';
    layoutOptions['elk.layered.thoroughness'] = '3';
  }

  const leaf = (id: string): ElkNode => ({ id, width: nodeSize.width, height: nodeSize.height });
  const groupIdByLabel =
    algorithmKey === 'layered' ? groupIds(vertices) : new Map<string, string>();
  const children: ElkNode[] = [];
  const membersByGroupId = new Map<string, ElkNode[]>();
  const labelByGroupId = new Map<string, string>();
  for (const { id, group } of vertices) {
    const groupId = group === undefined ? undefined : groupIdByLabel.get(group);
    if (group === undefined || groupId === undefined) {
      children.push(leaf(id));
      continue;
    }
    let members = membersByGroupId.get(groupId);
    if (members === undefined) {
      members = [];
      membersByGroupId.set(groupId, members);
      labelByGroupId.set(groupId, group);
      // ELK reads spacing from each compound node that contains vertices.
      children.push({
        id: groupId,
        layoutOptions: {
          ...layoutOptions,
          'elk.padding': `[top=${GROUP_PADDING.top},left=${GROUP_PADDING.side},bottom=${GROUP_PADDING.side},right=${GROUP_PADDING.side}]`,
        },
        children: members,
      });
    }
    members.push(leaf(id));
  }
  if (membersByGroupId.size > 0) {
    // Include child vertices so edges between groups affect layer placement.
    layoutOptions['elk.hierarchyHandling'] = 'INCLUDE_CHILDREN';
  }

  const result = await elk.layout({
    id: 'root',
    layoutOptions,
    children,
    edges: edges.map((e, i) => ({
      id: `e${i}`,
      sources: [e.from],
      targets: [e.to],
    })),
  });

  const positions = new Map<string, { x: number; y: number }>();
  const groups: LayoutGroup[] = [];
  for (const child of result.children ?? []) {
    const x = child.x ?? 0;
    const y = child.y ?? 0;
    const label = labelByGroupId.get(child.id);
    if (label === undefined) {
      positions.set(child.id, { x, y });
      continue;
    }
    groups.push({ id: child.id, label, x, y, width: child.width ?? 0, height: child.height ?? 0 });
    // ELK reports child positions relative to their compound node.
    for (const inner of child.children ?? []) {
      positions.set(inner.id, { x: x + (inner.x ?? 0), y: y + (inner.y ?? 0) });
    }
  }

  // Calculate the extent from node positions; ELK may offset nodes from the origin.
  const bounds = { minX: Infinity, minY: Infinity, maxX: 0, maxY: 0 };
  const extend = (x: number, y: number, width: number, height: number) => {
    bounds.minX = Math.min(bounds.minX, x);
    bounds.minY = Math.min(bounds.minY, y);
    bounds.maxX = Math.max(bounds.maxX, x + width);
    bounds.maxY = Math.max(bounds.maxY, y + height);
  };
  for (const { x, y } of positions.values()) {
    extend(x, y, nodeSize.width, nodeSize.height);
  }
  for (const group of groups) {
    extend(group.x, group.y, group.width, group.height);
  }
  const extent =
    positions.size === 0
      ? { width: 0, height: 0 }
      : { width: bounds.maxX - bounds.minX, height: bounds.maxY - bounds.minY };

  return { positions, groups, size: extent };
}
