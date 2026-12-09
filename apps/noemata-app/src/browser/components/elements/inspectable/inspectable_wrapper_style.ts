import type { CSSProperties } from 'react';

/**
 * Positioned, layout-transparent wrapper so the inspect shield can absolutely
 * cover the block. It's a flex column that takes the wrapped block's place in
 * the parent layout: `min-w/h: 0` let it shrink, and the parent controls its
 * cross-axis alignment. The wrapper stretches by default and centers when the
 * parent centers its children, as a table cell does. The fill variant adopts
 * the child's main-axis grow. `position: relative` establishes the containing
 * block for the absolutely positioned shield.
 *
 * Crucially the wrapper does **not** mirror the child's `width`/`height`; it
 * only honours the boundary's declared `fill` (see `ElementInspectableInput`),
 * so it never assumes the child is a panel or any particular size: a filling
 * child fills the slot (wrapper grows, child fills the wrapper), and a
 * content/`auto`/fixed child shrink-wraps.
 */
const WRAPPER_STYLE: CSSProperties = {
  position: 'relative',
  display: 'flex',
  flexDirection: 'column',
  minWidth: 0,
  minHeight: 0,
};

/** Wrapper for a child that fills its slot: grow on the parent's main axis. */
const FILL_WRAPPER_STYLE: CSSProperties = { ...WRAPPER_STYLE, flex: 1 };

/**
 * The wrapper style for an inspectable boundary with the given `fill`. Also
 * used by `StaleFrame`, which must take the boundary's exact place in the
 * parent layout when it wraps one — the fill contract is flex-based
 * (`flex: 1` and the parent's cross-axis alignment), so an intermediate box
 * must use the same flex column to preserve the layout during a refetch.
 */
export function inspectableWrapperStyle(fill: boolean): CSSProperties {
  return fill ? FILL_WRAPPER_STYLE : WRAPPER_STYLE;
}
