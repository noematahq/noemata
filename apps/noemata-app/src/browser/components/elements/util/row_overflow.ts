/** The measured widths of the items in a single-row strip, in CSS px. */
export interface RowMetrics {
  /** Intrinsic width of each item, in item order. */
  itemWidths: number[];
  /** Intrinsic width of the overflow trigger (measured at its widest count). */
  triggerWidth: number;
  /** The flex `gap` between adjacent items. */
  gap: number;
}

/**
 * How many leading items fit on one row, given the measured footprints and the
 * available width. Returns the full count when everything fits; otherwise the
 * largest prefix that leaves room for the overflow trigger (so the trigger is
 * always reachable). Returns `null` until the metrics and container width are
 * available.
 */
export function visibleItemCount(metrics: RowMetrics | null, available: number): number | null {
  if (!metrics || available === 0) {
    return null;
  }
  const { itemWidths, triggerWidth, gap } = metrics;
  const n = itemWidths.length;

  // prefix[k] = laid-out width of the first k items (k-1 gaps between them).
  const prefix = [0];
  for (let i = 0; i < n; i++) {
    prefix.push(prefix[i] + itemWidths[i] + (i > 0 ? gap : 0));
  }
  if (prefix[n] <= available) {
    return n;
  }

  // Doesn't all fit — reserve room for the trigger after k items.
  let best = 0;
  for (let k = 0; k <= n; k++) {
    const width = k === 0 ? triggerWidth : prefix[k] + gap + triggerWidth;
    if (width <= available) {
      best = k;
    } else if (k > 0) {
      break;
    }
  }
  return best;
}
