import { isPlainPrimaryClick } from '../../../routes/is_plain_primary_click.ts';

/**
 * Marker attribute on the wrapper around a stretched link's anchor. Lets the
 * host CSS target the overlay anchor precisely (and, in the table, exclude it
 * from the interactive-descendant raise rule).
 */
export const LINK_OVERLAY_ATTR = 'data-link-overlay';

/** Removes a box from view while keeping it in the accessibility tree. */
export const VISUALLY_HIDDEN_CSS = {
  position: 'absolute',
  width: '1px',
  height: '1px',
  margin: '-1px',
  padding: '0',
  overflow: 'hidden',
  clip: 'rect(0, 0, 0, 0)',
  whiteSpace: 'nowrap',
  borderWidth: '0',
} as const;

/**
 * The "stretched link" pattern shared by row/cell link modes (`@element/table`
 * rows, `@element/waffle` cells): the pre-rendered anchor is absolutely
 * positioned to cover its host, so a click anywhere navigates with native
 * anchor semantics (copy address, open in a new tab/window, keyboard focus),
 * while the anchor's label stays its accessible name only.
 */
export const STRETCHED_LINK_CSS = {
  [`& [${LINK_OVERLAY_ATTR}] a`]: {
    position: 'absolute',
    inset: '0',
    zIndex: 1,
    // A bare text-node label has no box the descendant rule below could
    // clip — zero the font so it never paints over the host's content while
    // staying in the accessibility tree.
    fontSize: 0,
  },
  // An unresolved required frame parameter leaves the label without an anchor.
  // Hide the label from the row while retaining it for assistive technology.
  [`& [${LINK_OVERLAY_ATTR}]:not(:has(a))`]: {
    display: 'none',
  },
  // Clip every descendant box, not just direct children: the label often
  // arrives wrapped in a `display: contents` node, which generates no box —
  // a `>`-scoped rule lands on it and clips nothing, while the text's real
  // box (e.g. the `@element/text` paragraph) sits a level deeper.
  [`& [${LINK_OVERLAY_ATTR}] a *`]: VISUALLY_HIDDEN_CSS,
} as const;

const STRETCHED_ANCHOR_SELECTOR = `[${LINK_OVERLAY_ATTR}] a`;

/** Whether the event's target is a host's stretched anchor or sits inside it. */
export function targetsStretchedLink(event: { target: EventTarget | null }): boolean {
  return (
    event.target instanceof Element && event.target.closest(STRETCHED_ANCHOR_SELECTOR) !== null
  );
}

/** The parts of a click event that {@link claimPeekClick} reads. */
type PeekClickEvent = Parameters<typeof isPlainPrimaryClick>[0] & { preventDefault: () => void };

/**
 * Cancels an unmodified primary-button click on a stretched `peek` anchor so
 * the caller can open its triggerable. Returns `false` for other clicks so the
 * anchor can handle them. Enter on a focused anchor also arrives as a click
 * and follows the same rule.
 */
export function claimPeekClick(event: PeekClickEvent): boolean {
  if (!isPlainPrimaryClick(event)) {
    return false;
  }
  event.preventDefault();
  return true;
}

/**
 * Click handler for a `peek` host. A click on the stretched anchor follows
 * {@link claimPeekClick}. A row whose link target is empty renders no anchor,
 * and a click anywhere on it opens the triggerable.
 */
export function peekClickHandler(activate: () => void): (
  event: PeekClickEvent & {
    target: EventTarget | null;
  },
) => void {
  return (event) => {
    if (!targetsStretchedLink(event) || claimPeekClick(event)) {
      activate();
    }
  };
}
