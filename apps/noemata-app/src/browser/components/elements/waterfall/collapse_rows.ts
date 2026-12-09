import {
  headerLabel,
  type WaterfallRow,
  type WaterfallRowCollapsed,
  type WaterfallRowNormal,
} from './waterfall.ts';

/**
 * Collapse consecutive children of the same parent that share the same header
 * label when their count reaches the given threshold.
 *
 * Returns a new row array with collapsed groups replaced by a single
 * `CollapsedRow` entry that carries the original events and gap information.
 */
export function collapseRows(rows: WaterfallRow[], threshold: number): WaterfallRow[] {
  if (threshold <= 1 || rows.length === 0) return rows;

  const result: WaterfallRow[] = [];
  let i = 0;

  while (i < rows.length) {
    const current = rows[i];

    // Only collapse normal rows that share the same parent
    if (current.kind !== 'normal') {
      result.push(current);
      i++;
      continue;
    }

    const parentId = current.event.parentId;
    const label = headerLabel(current.event.header);
    const depth = current.depth;

    // Collect consecutive siblings with the same label at the same depth
    let j = i + 1;
    while (j < rows.length) {
      const next = rows[j];
      if (
        next.kind !== 'normal' ||
        next.depth !== depth ||
        next.event.parentId !== parentId ||
        headerLabel(next.event.header) !== label
      ) {
        break;
      }
      j++;
    }

    const count = j - i;

    if (count >= threshold) {
      // Collect events from the normal rows in this group
      const events = [];
      for (let k = i; k < j; k++) {
        events.push((rows[k] as WaterfallRowNormal).event);
      }

      const gaps = computeGaps(events);

      const collapsed: WaterfallRowCollapsed = {
        kind: 'collapsed',
        event: events[0],
        events,
        depth,
        hasChildren: false,
        gaps,
      };

      result.push(collapsed);
      i = j;
    } else {
      result.push(current);
      i++;
    }
  }

  return result;
}

/**
 * Compute gaps between events — time ranges where no event is active.
 */
function computeGaps(
  events: Array<{ start: number; end: number }>,
): Array<{ start: number; end: number }> {
  if (events.length < 2) return [];

  // Sort by start
  const sorted = [...events].sort((a, b) => a.start - b.start);

  const gaps: Array<{ start: number; end: number }> = [];
  let maxEndSoFar = sorted[0].end;

  for (let i = 1; i < sorted.length; i++) {
    const e = sorted[i];
    if (e.start > maxEndSoFar) {
      gaps.push({ start: maxEndSoFar, end: e.start });
    }
    if (e.end > maxEndSoFar) {
      maxEndSoFar = e.end;
    }
  }

  return gaps;
}
