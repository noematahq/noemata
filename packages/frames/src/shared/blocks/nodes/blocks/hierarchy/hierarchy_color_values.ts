import type { HierarchyNode } from './hierarchy_node.ts';

/**
 * The distinct categorical colour values a hierarchy (treemap / arc / sunburst)
 * draws, for a shared colour scale to pool — matching how the renderer colours:
 *
 * - **no `color` column** → coloured by top-level group, so the values are the
 *   depth-1 group names;
 * - **with a `color` column** → the leaves' distinct `colorValue`s.
 *
 * Returns `[]` for an empty tree, so the caller keeps its uncoordinated scale.
 */
export function hierarchyColorValues(
  root: HierarchyNode | null,
  hasColorColumn: boolean,
): string[] {
  const groups = root?.children;
  if (!groups || groups.length === 0) {
    return [];
  }
  if (!hasColorColumn) {
    return groups.map((group) => group.name);
  }
  const values = new Set<string>();
  const visit = (node: HierarchyNode): void => {
    if (!node.children || node.children.length === 0) {
      if (node.colorValue !== null && node.colorValue !== undefined) {
        values.add(String(node.colorValue));
      }
      return;
    }
    for (const child of node.children) {
      visit(child);
    }
  };
  for (const group of groups) {
    visit(group);
  }
  return [...values];
}
