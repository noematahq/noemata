/** Attribute marking a `StaleFrame`, the wrapper around every resolved slot. */
export const STALE_FRAME_ATTRIBUTE = 'data-stale-frame';

/** Attribute on a `StaleFrame` that has a revalidation overlay, which gives it a box. */
export const STALE_OVERLAY_ATTRIBUTE = 'data-stale-overlay';

/**
 * CSS selector for the box a slot draws, given a selector matching slots in
 * the parent (e.g. `& > * + *`). A resolved slot's `StaleFrame` has no box
 * while the content is current, so the box is the frame's first child; a slot
 * with no frame (a loading skeleton) is its own box.
 */
export function slotBoxSelector(slots: string): string {
  const frame = `[${STALE_FRAME_ATTRIBUTE}]`;
  return `${slots}${frame} > :first-child, ${slots}:not(${frame})`;
}
