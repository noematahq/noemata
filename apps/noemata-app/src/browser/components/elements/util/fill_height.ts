/**
 * Chakra style props for the measured drawing area of a height-filling chart
 * (treemap, waffle, graph, …), given the height to fall back to.
 *
 * `height` is a *preferred* size, not a floor: `flex-shrink` lets a definite
 * container — a grid cell, a panel body — size the area exactly, while a
 * container with no height of its own (a stack, a row) keeps `intrinsic`
 * instead of collapsing. A `minHeight` floor cannot do both: it outranks the
 * container's own height, so the chart overflows the panel body and is clipped
 * or scrolled.
 *
 * Two things the caller owes for the shrink to bite: the area must be a flex
 * item of a column (the component's own root), and its content must not
 * contribute intrinsic height — absolutely positioned, or clipped by
 * `overflow: hidden`.
 */
export function fillHeight(intrinsic: string) {
  return { flex: '1 1 auto', height: intrinsic, minHeight: 0 } as const;
}
