import type { CSSProperties, ReactElement, ReactNode } from 'react';
import { inspectableWrapperStyle } from '../../inspectable/inspectable_wrapper_style.ts';
import { STALE_FRAME_ATTRIBUTE, STALE_OVERLAY_ATTRIBUTE } from './slot_box.ts';

/**
 * No overlay: the frame is a no-box passthrough, so the resolved state lays
 * out exactly as if the frame weren't there. Keeping the SAME element mounted
 * across resolved ↔ stale is the point — swapping a wrapper in and out would
 * remount the whole content subtree (React can't reparent), and a plot or
 * table remounting on every refetch reads as a flash.
 */
const INACTIVE_STYLE: CSSProperties = { display: 'contents' };

/**
 * Positions a revalidation `overlay` (a {@link BlockLoadingOverlay} or
 * {@link BlockErrorOverlay}) over preserved (stale) block content. Always
 * mounted around resolved content — pass `overlay: null` when the block is
 * current — so entering and leaving the stale state never remounts the
 * content subtree; only this element's style and the overlay change.
 *
 * Mounting an overlay is a layout event, not just a paint: the scrim needs a
 * box to position against, and that box must take the content's place in the
 * parent AND hand it straight back, or the block resizes underneath it. That is
 * {@link inspectableWrapperStyle}'s job already, so the frame borrows it rather
 * than inventing a second contract. As a flex column it holds all three cases a
 * box between parent and content otherwise breaks: a filling child keeps
 * filling (`height: 'fill'` lowers to `flex: 1`, which a non-flex box makes
 * inert), a content-sized child is not stretched, and content with several
 * roots stacks at each root's own height.
 *
 * No static box reproduces `display: contents` in every parent, and the one
 * divergence left is deliberate: a content-sized child in a parent that WOULD
 * have stretched it (a fixed grid cell) keeps its content height here. That is
 * invisible unless the child paints its own box, and it is what the frame
 * already did before it was a flex column.
 *
 * `overlay` is a `ReactElement | null` rather than a `ReactNode`, so the
 * idiomatic `overlay={cond && <Overlay />}` cannot typecheck: `false` is a
 * perfectly good `ReactNode` and is not `null`, which would box the frame with
 * nothing on screen — the exact desync this element exists to prevent.
 */
export function StaleFrame({
  fill,
  overlay,
  children,
}: {
  /**
   * The wrapped content's declared fill. Omit where it is unknown (anything but
   * an inspect boundary): the frame then takes the filling wrapper, because the
   * two ways of being wrong are not symmetric — over-covering claims some empty
   * space, while shrink-wrapping a filling child collapses it (`fillsAxis`).
   */
  fill?: boolean;
  /** The revalidation overlay, or `null` while the content is current. */
  overlay: ReactElement | null;
  children: ReactNode;
}) {
  const style = overlay === null ? INACTIVE_STYLE : inspectableWrapperStyle(fill ?? true);
  return (
    <div
      style={style}
      {...{
        [STALE_FRAME_ATTRIBUTE]: '',
        ...(overlay !== null && { [STALE_OVERLAY_ATTRIBUTE]: '' }),
      }}
    >
      {children}
      {overlay}
    </div>
  );
}
