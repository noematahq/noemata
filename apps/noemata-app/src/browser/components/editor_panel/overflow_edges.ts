/** Whether content is scrolled out of view past each horizontal edge of a box. */
export interface OverflowEdges {
  start: boolean;
  end: boolean;
}

/**
 * The edges of a horizontally scrolling box that hide content. Allows one
 * pixel of rounding, because fractional widths can leave `scrollLeft` just
 * short of its maximum.
 */
export function overflowEdgesOf({
  scrollLeft,
  clientWidth,
  scrollWidth,
}: {
  scrollLeft: number;
  clientWidth: number;
  scrollWidth: number;
}): OverflowEdges {
  return { start: scrollLeft > 1, end: scrollLeft + clientWidth < scrollWidth - 1 };
}
