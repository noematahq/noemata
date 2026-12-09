import { describe, expect, it } from 'vitest';
import { visibleItemCount, type RowMetrics } from './row_overflow.ts';

/** Build metrics for `n` equal-width items, an explicit trigger and gap. */
function metrics(
  itemWidth: number,
  count: number,
  { triggerWidth = 30, gap = 12 } = {},
): RowMetrics {
  return { itemWidths: Array.from({ length: count }, () => itemWidth), triggerWidth, gap };
}

describe('visibleItemCount', () => {
  it('returns null until measured (no metrics or zero width)', () => {
    expect(visibleItemCount(null, 500)).toBeNull();
    expect(visibleItemCount(metrics(80, 5), 0)).toBeNull();
  });

  it('shows every item with no overflow when they all fit', () => {
    // 5 × 80 + 4 × 12 gap = 448 ≤ 500.
    expect(visibleItemCount(metrics(80, 5), 500)).toBe(5);
  });

  it('reserves room for the trigger once items overflow', () => {
    // 10 items can't fit; the largest prefix that leaves room for "+N" wins.
    // prefix[k] = 80k + 12(k-1); +12 gap +30 trigger must be ≤ 300.
    // k=2 → 172 +12 +30 = 214 ≤ 300; k=3 → 264 +12 +30 = 306 > 300.
    expect(visibleItemCount(metrics(80, 10), 300)).toBe(2);
  });

  it('collapses everything into the menu when not even one item fits beside the trigger', () => {
    // A single 200px item + gap + trigger exceeds 150, so show only the trigger.
    expect(visibleItemCount(metrics(200, 4), 150)).toBe(0);
  });

  it('handles a single item that fits', () => {
    expect(visibleItemCount(metrics(80, 1), 500)).toBe(1);
  });
});
