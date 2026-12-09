import {
  LINK_OVERLAY_ATTR,
  STRETCHED_LINK_CSS,
  VISUALLY_HIDDEN_CSS,
} from '../util/stretched_link.ts';

/** Marks the wrapper of each event's anchor; its value is the event's `index`. */
export const RAIL_LINK_ATTR = 'data-rail-link';

/**
 * Hit-band CSS for a rail whose events are links. Every event's anchor is
 * mounted. The active event's anchor is stretched over the band (see
 * `STRETCHED_LINK_CSS`); the others are visually hidden and stay in the
 * accessibility tree. An event whose link target is empty renders no anchor,
 * and its label is hidden.
 */
export const RAIL_LINK_CSS = {
  ...STRETCHED_LINK_CSS,
  [`& [${RAIL_LINK_ATTR}]:not([${LINK_OVERLAY_ATTR}]) a`]: VISUALLY_HIDDEN_CSS,
  [`& [${RAIL_LINK_ATTR}]:not(:has(a))`]: { display: 'none' },
} as const;
