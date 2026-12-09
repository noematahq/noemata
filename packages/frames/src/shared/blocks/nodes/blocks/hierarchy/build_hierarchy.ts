import type { HierarchyNode } from './hierarchy_node.ts';

interface BuildHierarchyInput {
  rows: Array<Record<string, unknown>>;
  group: string | string[];
  value: string;
  color?: string;
}

const ROOT_ID = 'root';

/**
 * Convert flat columnar rows into a hierarchy ready for `d3.hierarchy()`.
 *
 * Rows that share a group path are summed at the leaf. Rows with a
 * `null`/`undefined` group column, or a non-finite / non-positive `value`,
 * are skipped — d3 can't size them and they'd otherwise produce spurious
 * "undefined" leaves. A single-column `group` produces a one-level hierarchy
 * (root → leaves), which renders as a pie/donut; an array nests outermost →
 * innermost for a treemap or sunburst.
 *
 * Internal-node `value` is left at 0; d3's `.sum()` recomputes ancestor totals
 * from the leaves.
 */
export function buildHierarchy(input: BuildHierarchyInput): HierarchyNode {
  const { rows, value, color } = input;
  const groupColumns = Array.isArray(input.group) ? input.group : [input.group];

  const root: HierarchyNode = { id: ROOT_ID, name: ROOT_ID, value: 0, children: [] };
  const childIndex = new Map<HierarchyNode, Map<string, HierarchyNode>>();

  for (const row of rows) {
    const path = pathOf(row, groupColumns);
    if (path === null) {
      continue;
    }
    const numericValue = Number(row[value]);
    if (!Number.isFinite(numericValue) || numericValue <= 0) {
      continue;
    }

    const leaf = ensurePath(root, path, childIndex);
    leaf.value += numericValue;
    if (color !== undefined) {
      // Last-write-wins for repeated leaf paths — fine for the columnar case
      // where rows aggregate up to a single leaf.
      leaf.colorValue = row[color] as HierarchyNode['colorValue'];
    }
  }

  return root;
}

function pathOf(row: Record<string, unknown>, columns: string[]): string[] | null {
  const path: string[] = [];
  for (const column of columns) {
    const raw = row[column];
    if (raw === null || raw === undefined) {
      return null;
    }
    path.push(String(raw));
  }
  return path.length > 0 ? path : null;
}

function ensurePath(
  root: HierarchyNode,
  path: string[],
  index: Map<HierarchyNode, Map<string, HierarchyNode>>,
): HierarchyNode {
  let node = root;
  for (const segment of path) {
    let bucket = index.get(node);
    if (!bucket) {
      bucket = new Map();
      index.set(node, bucket);
    }
    let next = bucket.get(segment);
    if (!next) {
      next = { id: `${node.id}/${segment}`, name: segment, value: 0 };
      if (!node.children) {
        node.children = [];
      }
      node.children.push(next);
      bucket.set(segment, next);
    }
    node = next;
  }
  return node;
}
