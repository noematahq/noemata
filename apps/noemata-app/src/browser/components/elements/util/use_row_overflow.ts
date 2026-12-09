import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { visibleItemCount, type RowMetrics } from './row_overflow.ts';
import { useDimensions } from './use_dimensions.ts';

/**
 * Returns the leading items that fit in a single-row strip. The caller renders
 * the remaining items behind an overflow trigger.
 *
 * Attach `rowRef` to the visible row. While `measuring` is true, render a
 * hidden row on `measureRef` with every item followed by the widest trigger.
 * `itemsKey` identifies item widths. The hook measures once per key and
 * recalculates the split when the row resizes.
 */
export function useRowOverflow(itemsKey: string, itemCount: number) {
  const { ref: rowRef, width } = useDimensions<HTMLDivElement>();
  const measureRef = useRef<HTMLDivElement>(null);
  const [metrics, setMetrics] = useState<RowMetrics | null>(null);

  const [measuredKey, setMeasuredKey] = useState(itemsKey);
  if (measuredKey !== itemsKey) {
    setMeasuredKey(itemsKey);
    setMetrics(null);
  }

  useLayoutEffect(() => {
    if (metrics) {
      return;
    }
    const row = measureRef.current;
    if (!row) {
      return;
    }
    const rects = Array.from(row.children).map((child) => child.getBoundingClientRect());
    if (rects.length === 0) {
      return;
    }
    const itemWidths = rects.slice(0, -1).map((rect) => rect.width);
    const triggerWidth = rects[rects.length - 1].width;
    // The trigger is always the last child, so a non-empty strip has two rects.
    const gap = rects.length >= 2 ? rects[1].left - rects[0].left - rects[0].width : 0;
    setMetrics({ itemWidths, triggerWidth, gap });
    // `itemsKey` reruns the measurement when the previous key rendered no row.
  }, [metrics, itemsKey]);

  // Show every item until measurement finishes; the row clips any overflow.
  const shown = useMemo(
    () => visibleItemCount(metrics, width) ?? itemCount,
    [metrics, width, itemCount],
  );

  return { rowRef, measureRef, measuring: metrics === null, shown };
}
