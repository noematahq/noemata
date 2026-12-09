import type {
  WaterfallDisplay,
  WaterfallEvent,
} from '@noemata/frames/shared/blocks/nodes/blocks/waterfall/waterfall_element.ts';
import type { WaterfallRow, WaterfallRowNormal, WaterfallTreeResult } from './waterfall.ts';

/**
 * Well-known sentinel id for the synthetic "Orphaned events" parent row.
 * Used by the component to render orphan grouping differently.
 */
export const ORPHAN_PARENT_ID = '__waterfall_orphan_parent__';

/**
 * Build an ordered list of WaterfallRow objects from raw events.
 *
 * - **nested** (default): iterative DFS walk with depth-based indentation.
 *   Handles cycles (self-referencing / mutual parentId) and orphans (events
 *   whose parentId doesn't match any event id).  Orphans are grouped under a
 *   synthetic parent row.
 * - **flat**: sorted by start time, depth = 0.
 */
export function buildWaterfallTree(
  events: WaterfallEvent[],
  display?: WaterfallDisplay,
): WaterfallTreeResult {
  if (events.length === 0) {
    return { rows: [], minStart: 0, maxEnd: 0 };
  }

  const isFlat = display !== undefined && 'flat' in display;

  let minStart = Infinity;
  let maxEnd = -Infinity;

  const eventIds = new Set<string>();
  for (const e of events) {
    eventIds.add(e.id);
    if (e.start < minStart) minStart = e.start;
    if (e.end > maxEnd) maxEnd = e.end;
  }

  // Index children by parentId.
  // Skip self-references (parentId === id) — treat them as roots instead.
  const childrenMap = new Map<string | null, WaterfallEvent[]>();
  for (const e of events) {
    const parentKey = e.parentId === '' || e.parentId === e.id ? null : e.parentId;
    let list = childrenMap.get(parentKey);
    if (!list) {
      list = [];
      childrenMap.set(parentKey, list);
    }
    list.push(e);
  }

  let rows: WaterfallRow[];

  if (isFlat) {
    rows = [...events]
      .sort((a, b) => a.start - b.start)
      .map((event): WaterfallRowNormal => ({
        kind: 'normal',
        event,
        depth: 0,
        hasChildren: (childrenMap.get(event.id)?.length ?? 0) > 0,
      }));
  } else {
    rows = buildNested(childrenMap, events);
  }

  return { rows, minStart, maxEnd };
}

/**
 * Iterative DFS with cycle detection and orphan grouping.
 * Events whose parentId doesn't match any event are collected under
 * a synthetic "Orphaned events" parent at the end of the list.
 */
function buildNested(
  childrenMap: Map<string | null, WaterfallEvent[]>,
  events: WaterfallEvent[],
): WaterfallRow[] {
  // Sort children by start time within each group
  for (const list of childrenMap.values()) {
    list.sort((a, b) => a.start - b.start);
  }

  const rows: WaterfallRow[] = [];
  const visited = new Set<string>();

  // Iterative DFS using an explicit stack — avoids call-stack overflow on deep
  // traces (10k+). Stack entries are pushed in reverse order so first child
  // is processed first (LIFO).

  type StackEntry = { event: WaterfallEvent; depth: number };
  const stack: StackEntry[] = [];

  // Seed with root-level events (parentId = null, or self-references)
  const roots = childrenMap.get(null);
  if (roots) {
    for (let i = roots.length - 1; i >= 0; i--) {
      stack.push({ event: roots[i], depth: 0 });
    }
  }

  while (stack.length > 0) {
    const { event, depth } = stack.pop()!;

    // Cycle detection: skip already visited events
    if (visited.has(event.id)) continue;
    visited.add(event.id);

    const children = childrenMap.get(event.id);
    // Only count non-visited children as real children
    const childCount = children?.filter((c) => !visited.has(c.id)).length ?? 0;
    rows.push({ kind: 'normal', event, depth, hasChildren: childCount > 0 });

    // Push children in reverse order for correct traversal order
    if (children) {
      for (let i = children.length - 1; i >= 0; i--) {
        const child = children[i];
        if (!visited.has(child.id)) {
          stack.push({ event: child, depth: depth + 1 });
        }
      }
    }
  }

  // Collect orphans: events not visited by the DFS walk.
  // These have a parentId that references a non-existent event.
  const orphans: WaterfallEvent[] = [];
  for (const e of events) {
    if (!visited.has(e.id)) {
      orphans.push(e);
    }
  }

  if (orphans.length > 0) {
    orphans.sort((a, b) => a.start - b.start);

    // Create a synthetic parent event that spans all orphans
    const orphanStart = orphans.reduce((m, e) => Math.min(m, e.start), Infinity);
    const orphanEnd = orphans.reduce((m, e) => Math.max(m, e.end), -Infinity);
    const syntheticParent: WaterfallEvent = {
      id: ORPHAN_PARENT_ID,
      parentId: null,
      start: orphanStart,
      end: orphanEnd,
      duration: orphanEnd - orphanStart,
      header: { label: 'Orphaned events' },
    };

    rows.push({
      kind: 'normal',
      event: syntheticParent,
      depth: 0,
      hasChildren: true,
    });

    // Add orphans as children at depth 1.
    // Also do an iterative DFS on each orphan to include its own subtree.
    const orphanVisited = new Set<string>();
    const orphanStack: StackEntry[] = [];
    for (let i = orphans.length - 1; i >= 0; i--) {
      orphanStack.push({ event: orphans[i], depth: 1 });
    }
    while (orphanStack.length > 0) {
      const { event, depth } = orphanStack.pop()!;
      if (orphanVisited.has(event.id)) continue;
      orphanVisited.add(event.id);
      visited.add(event.id);

      const children = childrenMap.get(event.id);
      const childCount =
        children?.filter((c) => !visited.has(c.id) && !orphanVisited.has(c.id)).length ?? 0;
      rows.push({ kind: 'normal', event, depth, hasChildren: childCount > 0 });

      if (children) {
        for (let i = children.length - 1; i >= 0; i--) {
          const child = children[i];
          if (!visited.has(child.id) && !orphanVisited.has(child.id)) {
            orphanStack.push({ event: child, depth: depth + 1 });
          }
        }
      }
    }
  }

  return rows;
}
