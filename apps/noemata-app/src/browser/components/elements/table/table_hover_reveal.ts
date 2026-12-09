/** Class the reveal CSS targets so a hover trigger appears on hover / focus. */
export const TABLE_HOVER_TRIGGER_CLASS = 'table-hover-trigger';

/**
 * Hover reveal for a cell's or header's action trigger: invisible until the
 * cell is hovered or the button itself is keyboard-focused.
 *
 * Deliberately not transitioned — a pointer moving across a dense table crosses
 * many cells, and fading each one in reads as lag rather than polish. The
 * trigger keeps its box while hidden, so revealing it never reflows the row.
 */
export const TABLE_HOVER_REVEAL_CSS = {
  [`& .${TABLE_HOVER_TRIGGER_CLASS}`]: {
    opacity: 0,
    // The button recipe transitions `opacity` among its hover properties, so
    // hiding it here is not enough to make the reveal instant — the recipe's
    // transition has to be turned off on this button.
    transitionProperty: 'none',
  },
  [`&:hover .${TABLE_HOVER_TRIGGER_CLASS}, & .${TABLE_HOVER_TRIGGER_CLASS}:focus-visible`]: {
    opacity: 1,
  },
} as const;
