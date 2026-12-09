import { useCallback } from 'react';
import { useLocalStorage } from '../../hooks/use_local_storage.ts';

const CONTAINER_WIDTH_KEY = 'noemata:side-panel:container-width';
const COLUMN_SHARE_KEY = 'noemata:side-panel:column-share';
const BOTTOM_SHARE_KEY = 'noemata:side-panel:bottom-share';

/** Side-region width, as a percentage of the viewport. */
const DEFAULT_CONTAINER_WIDTH = 30;
/**
 * Hard floor on the side region's rendered width, in pixels. Enforced by
 * `Chrome` (as the splitter's `minSize` and a render-time floor) rather than
 * here, since it depends on the measured viewport width; this module keeps the
 * persisted percentage within a sane band.
 */
export const SIDE_PANEL_MIN_WIDTH_PX = 240;
const MIN_CONTAINER_WIDTH = 5;
/** Widest the side region may get, as a percentage of the viewport. */
export const SIDE_PANEL_MAX_WIDTH = 60;

/** Default and minimum share either panel may take of the container. */
const DEFAULT_COLUMN_SHARE = 0.5;
export const MIN_PANEL_SHARE = 0.25;

/** Default share of the side region the bottom row takes when stacked below the top row. */
const DEFAULT_BOTTOM_SHARE = 0.4;

function clampContainerWidth(value: number): number {
  return Math.min(SIDE_PANEL_MAX_WIDTH, Math.max(MIN_CONTAINER_WIDTH, value));
}

function clampShare(value: number): number {
  return Math.min(1 - MIN_PANEL_SHARE, Math.max(MIN_PANEL_SHARE, value));
}

/**
 * The left column's new share of the container after the side region is resized
 * to `nextWidth`, splitting the change evenly between the two open panels so
 * both edges move by the same amount (rather than one panel absorbing it all).
 */
export function evenSplitShare(
  containerWidth: number,
  columnShare: number,
  nextWidth: number,
): number {
  const delta = nextWidth - containerWidth;
  const leftWidth = containerWidth * columnShare + delta / 2;
  return clampShare(leftWidth / nextWidth);
}

export interface SidePanelLayout {
  /** Side-region width as a percentage of the viewport. */
  containerWidth: number;
  /**
   * The left column's share of the container (0..1); the right column takes the
   * remainder. Shared by both rows — notebook|agent on top, editor|debug below —
   * so their dividers stay aligned and dragging either one splits the width for
   * both. The container itself is what persists, so opening or closing a panel
   * re-splits the same region rather than resizing it.
   */
  columnShare: number;
  /**
   * Resize the side region to `nextWidth` (viewport %). When a row has both
   * panels open the change is distributed evenly between the columns; otherwise
   * the single open panel takes the whole region.
   */
  resizeContainer(nextWidth: number, splitRow: boolean): void;
  /** Re-split the container, giving the left column `share` of it (0..1). */
  setColumnShare(share: number): void;
  /**
   * The bottom row's share of the side region's height when stacked below the
   * agent/notebook row (0..1); the top row takes the remainder.
   */
  bottomShare: number;
  /** Re-split the side region vertically, giving the bottom row `share` (0..1). */
  setBottomShare(share: number): void;
}

/**
 * The side region's layout: a persisted container width (viewport %) plus the
 * left column's relative share of it. Both are persisted and synced across tabs
 * via `useLocalStorage`. The container is the stable dimension — toggling a
 * panel re-splits it in place — and dragging its outer edge grows or shrinks the
 * open panels evenly.
 */
export function useSidePanelLayout(): SidePanelLayout {
  const [containerWidth, setContainerWidth] = useLocalStorage<number>(
    CONTAINER_WIDTH_KEY,
    () => DEFAULT_CONTAINER_WIDTH,
  );
  const [columnShare, setShare] = useLocalStorage<number>(
    COLUMN_SHARE_KEY,
    () => DEFAULT_COLUMN_SHARE,
  );
  const [bottomShare, setBottomShareRaw] = useLocalStorage<number>(
    BOTTOM_SHARE_KEY,
    () => DEFAULT_BOTTOM_SHARE,
  );

  const setColumnShare = useCallback((share: number) => setShare(clampShare(share)), [setShare]);
  const setBottomShare = useCallback(
    (share: number) => setBottomShareRaw(clampShare(share)),
    [setBottomShareRaw],
  );

  const resizeContainer = useCallback(
    (nextWidth: number, splitRow: boolean) => {
      const clamped = clampContainerWidth(nextWidth);
      if (splitRow) {
        setShare(evenSplitShare(containerWidth, columnShare, clamped));
      }
      setContainerWidth(clamped);
    },
    [containerWidth, columnShare, setContainerWidth, setShare],
  );

  return {
    containerWidth,
    columnShare,
    resizeContainer,
    setColumnShare,
    bottomShare,
    setBottomShare,
  };
}
