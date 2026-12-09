/**
 * Collapse the 1px seam between adjacent attached controls into a single
 * shared border, and lift whichever is hovered/focused so its full border
 * shows on top. Apply to the flex container of a control group (the
 * timerange trigger + refresh, a filter pill's segments).
 */
export const ATTACHED_CONTROLS_CSS = {
  '& > *': { position: 'relative' },
  '& > * + *': { marginInlineStart: '-1px' },
  '& > *:hover, & > *:focus-within': { zIndex: 1 },
} as const;
