/**
 * A node in a value-weighted hierarchy, the common data model behind every
 * part-of-whole visualization (`@block/treemap`, and `@block/arc` in each of
 * its `pie` / `donut` / `sunburst` shapes). Built by
 * {@link buildHierarchy} from flat columnar rows and fed to d3-hierarchy
 * (`treemap()` for rects, `partition()` for arcs).
 *
 * Internal nodes carry `children`; leaves carry a numeric `value` and an
 * optional `colorValue`. A single-column `group` yields a flat, one-level
 * hierarchy (root → leaves) — i.e. a pie.
 */
export interface HierarchyNode {
  /** Unique id, formed by joining the group path with `/`. */
  id: string;
  /** Last path segment — used as the visible label. */
  name: string;
  /** Sum of leaf values for this subtree (filled in by d3's `sum`). */
  value: number;
  /** Raw color-column value at the leaf, if any. */
  colorValue?: number | string | null;
  children?: HierarchyNode[];
}

/**
 * Whether a built hierarchy has nothing to draw. `buildHierarchy` always
 * returns a root, so emptiness is the absence of children — the same verdict
 * the renderers use to swap in their empty state, shared so the reducer's
 * decision (whether to mount an authored CTA) and the component's cannot drift.
 */
export function isHierarchyEmpty(root: HierarchyNode): boolean {
  return !root.children?.length;
}
