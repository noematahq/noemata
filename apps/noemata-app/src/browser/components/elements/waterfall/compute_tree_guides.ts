/**
 * Per-row hierarchy guides for the `tree` waterfall variant (design E).
 *
 * `guides[i]` has one entry per indentation column to the left of row `i`'s
 * toggle (so its length equals the row's depth). Entry `j` is `true` when a
 * vertical line passes fully through column `j` — i.e. the ancestor whose
 * toggle sits in that column still has a later sibling below this row. The
 * last entry doubles as the row's own elbow: `true` → `├` (more siblings
 * follow, line continues down), `false` → `└` (last child, line stops at the
 * elbow). Roots (depth 0) get an empty array.
 *
 * The renderer ({@link WaterfallTreeGuides}) turns this into contiguous
 * vertical + horizontal strokes; keeping the geometry here as plain booleans
 * makes it trivially testable.
 *
 * The input is assumed depth-first (a parent immediately precedes its
 * subtree), exactly how `buildWaterfallTree` emits rows.
 */
export type TreeGuide = boolean[];

export function computeTreeGuides(rows: ReadonlyArray<{ depth: number }>): TreeGuide[] {
  const n = rows.length;

  // Pass 1: mark whether each row is the last child among its siblings.
  const isLast = new Array<boolean>(n).fill(true);
  const lastAtDepth: number[] = [];
  let maxDepth = 0;
  for (let i = 0; i < n; i++) {
    const depth = rows[i].depth;
    for (let k = depth + 1; k <= maxDepth; k++) {
      lastAtDepth[k] = -1;
    }
    const previousSibling = lastAtDepth[depth];
    if (previousSibling !== undefined && previousSibling >= 0) {
      isLast[previousSibling] = false;
    }
    lastAtDepth[depth] = i;
    if (depth > maxDepth) {
      maxDepth = depth;
    }
  }

  // Pass 2: a column's vertical continues iff the path-child one level deeper
  // is not its parent's last child. `ancestorIsLast[k]` tracks the current
  // path's last-ness at depth k (the elbow column reads this row's own).
  const guides = new Array<TreeGuide>(n);
  const ancestorIsLast: boolean[] = [];
  for (let i = 0; i < n; i++) {
    const depth = rows[i].depth;
    ancestorIsLast[depth] = isLast[i];
    const verticals: boolean[] = [];
    for (let j = 0; j < depth; j++) {
      verticals.push(!ancestorIsLast[j + 1]);
    }
    guides[i] = verticals;
  }
  return guides;
}
