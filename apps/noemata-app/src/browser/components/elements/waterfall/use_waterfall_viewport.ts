import { useCallback, useState } from 'react';

export interface WaterfallViewport {
  viewStart: number;
  viewEnd: number;
}

export interface UseWaterfallViewportOptions {
  minStart: number;
  maxEnd: number;
}

/**
 * Manages a zoomable/pannable time viewport within fixed data bounds.
 * Resets to show the full range when `minStart` / `maxEnd` change.
 */
export function useWaterfallViewport({ minStart, maxEnd }: UseWaterfallViewportOptions) {
  // Store bounds alongside viewport so we can detect when data changes.
  // When minStart/maxEnd change, we reset to show the full range.
  const [{ viewport, trackedMin, trackedMax }, setInternalState] = useState(() => ({
    viewport: { viewStart: minStart, viewEnd: maxEnd } as WaterfallViewport,
    trackedMin: minStart,
    trackedMax: maxEnd,
  }));

  // Detect data-bounds change synchronously, without refs or effects.
  if (trackedMin !== minStart || trackedMax !== maxEnd) {
    const newViewport = maxEnd > minStart ? { viewStart: minStart, viewEnd: maxEnd } : viewport;
    setInternalState({ viewport: newViewport, trackedMin: minStart, trackedMax: maxEnd });
  }

  const setViewportState = useCallback(
    (next: WaterfallViewport | ((prev: WaterfallViewport) => WaterfallViewport)) => {
      setInternalState((prev) => ({
        ...prev,
        viewport: typeof next === 'function' ? next(prev.viewport) : next,
      }));
    },
    [],
  );

  /**
   * Constrains a viewport range to the data bounds.
   * Enforces a minimum span (0.1% of total) and shifts the
   * window inward when it would exceed either edge.
   */
  const clamp = useCallback(
    (start: number, end: number): WaterfallViewport => {
      const span = maxEnd - minStart;
      const minSpan = span * 0.001;
      let s = start;
      let e = end;
      if (e - s < minSpan) {
        const mid = (s + e) / 2;
        s = mid - minSpan / 2;
        e = mid + minSpan / 2;
      }
      if (s < minStart) {
        e += minStart - s;
        s = minStart;
      }
      if (e > maxEnd) {
        s -= e - maxEnd;
        e = maxEnd;
      }
      s = Math.max(s, minStart);
      e = Math.min(e, maxEnd);
      return { viewStart: s, viewEnd: e };
    },
    [minStart, maxEnd],
  );

  const setViewport = useCallback(
    (start: number, end: number) => {
      setViewportState(clamp(start, end));
    },
    [clamp, setViewportState],
  );

  const pan = useCallback(
    (delta: number) => {
      setViewportState((prev) => clamp(prev.viewStart + delta, prev.viewEnd + delta));
    },
    [clamp, setViewportState],
  );

  /**
   * Scale the viewport by `factor` around a time `anchor`.
   * The anchor stays at the same relative pixel position after zoom.
   */
  const zoomAt = useCallback(
    (factor: number, anchor: number) => {
      setViewportState((prev) => {
        const span = prev.viewEnd - prev.viewStart;
        const newSpan = span * factor;
        const anchorRatio = (anchor - prev.viewStart) / span;
        const newStart = anchor - newSpan * anchorRatio;
        const newEnd = newStart + newSpan;
        return clamp(newStart, newEnd);
      });
    },
    [clamp, setViewportState],
  );

  return {
    viewport,
    setViewport,
    pan,
    zoomAt,
  };
}
