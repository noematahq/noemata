import { hierarchy, treemap, treemapSquarify, type HierarchyRectangularNode } from 'd3-hierarchy';
import type { HierarchyNode } from '@noemata/frames/shared/blocks/nodes/blocks/hierarchy/hierarchy_node.ts';

export type TreemapNode = HierarchyRectangularNode<HierarchyNode>;

export interface LayoutOptions {
  width: number;
  height: number;
}

/** Height of the label band reserved at the top of a group's rect. */
const HEADER_HEIGHT = 22;

/**
 * Smallest group rect that earns a header band: room to letter the name
 * across, and room for a labelled cell underneath. Below either, the band
 * reads as a blank gap in the middle of the map rather than a title.
 */
const HEADER_MIN_WIDTH = 56;
const HEADER_MIN_HEIGHT = 56;

/**
 * Band the layout reserves above a group's children. The root never gets one
 * — its name lives in the breadcrumb, and a band there would be a dead strip
 * across the top of the map.
 */
function headerPadding(node: TreemapNode): number {
  if (node.depth === 0) {
    return 0;
  }
  const fits = node.x1 - node.x0 >= HEADER_MIN_WIDTH && node.y1 - node.y0 >= HEADER_MIN_HEIGHT;
  return fits ? HEADER_HEIGHT : 0;
}

/**
 * Run d3-hierarchy's `treemap()` against `root`. The returned node and
 * its descendants carry `x0/x1/y0/y1` rect coordinates that the renderer
 * reads directly. Groups tile their parent edge to edge; the only padding
 * is the per-group header band ({@link headerPadding}).
 */
export function layoutTreemap(root: HierarchyNode, options: LayoutOptions): TreemapNode {
  const h = hierarchy<HierarchyNode>(root, (d) => d.children).sum((d) =>
    d.children && d.children.length > 0 ? 0 : d.value,
  );

  const layout = treemap<HierarchyNode>()
    .tile(treemapSquarify)
    .size([Math.max(1, options.width), Math.max(1, options.height)])
    .paddingTop(headerPadding)
    .round(true);

  return layout(h);
}

/**
 * Height of the label band the layout actually reserved above `node`'s
 * children — the strip they leave uncovered. Zero for leaves and for groups
 * whose band {@link headerPadding} suppressed.
 *
 * Read post-layout rather than re-deriving the padding, so rounding can't
 * put the band the renderer draws out of step with the one the cells sit
 * below.
 */
export function headerHeight(node: TreemapNode): number {
  const children = node.children;
  if (!children?.length) {
    return 0;
  }
  let top = Infinity;
  for (const child of children) {
    if (child.y0 < top) {
      top = child.y0;
    }
  }
  return Math.max(0, top - node.y0);
}

/**
 * Locate a node by `data.id`. Returns `null` when the id has rolled out
 * of the current layout — callers fall back to the root.
 */
export function findNodeById(node: TreemapNode, id: string): TreemapNode | null {
  if (node.data.id === id) {
    return node;
  }
  if (!node.children) {
    return null;
  }
  for (const child of node.children) {
    const hit = findNodeById(child, id);
    if (hit) {
      return hit;
    }
  }
  return null;
}

/**
 * `true` when `node` is any descendant of `focus` in the layout. The
 * focused node itself is never visible.
 */
export function isVisibleAt(node: TreemapNode, focus: TreemapNode): boolean {
  if (node === focus) {
    return false;
  }
  let cursor: TreemapNode | null = node.parent;
  while (cursor) {
    if (cursor === focus) {
      return true;
    }
    cursor = cursor.parent;
  }
  return false;
}

/**
 * Working set of cells to render for the current focus. We always
 * include the focus's siblings (and their subtrees) so out-going cells
 * animate off-screen with the wrapper transform instead of popping.
 */
export function collectCells(focus: TreemapNode): TreemapNode[] {
  const seen = new Set<TreemapNode>();
  const result: TreemapNode[] = [];

  const visit = (node: TreemapNode): void => {
    if (seen.has(node)) {
      return;
    }
    seen.add(node);
    if (node.depth > 0) {
      result.push(node);
    }
    for (const child of node.children ?? []) {
      visit(child);
    }
  };

  const siblings = focus.parent?.children ?? [focus];
  for (const sibling of siblings) {
    visit(sibling);
  }
  for (const child of focus.children ?? []) {
    visit(child);
  }
  return result;
}
