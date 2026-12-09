/**
 * A fixed line-height for a row's text, pinned so the per-row height and the
 * list snap-height agree exactly. A plain `lh` unit resolves against each
 * element's own line-height, and a scroll container's line-height differs from
 * the rows' — which made an N-row snap show ~N+1 rows. This concrete metric is
 * applied to both the row text and used in the height calcs below.
 */
export const TYPEAHEAD_ROW_LINE_HEIGHT = '1rem';

/**
 * Reserved row heights as Panda token-interpolated `calc()` strings (the same
 * `{spacing.*}` syntax Chakra resolves inside the `css` prop). Reserving a fixed
 * height per density keeps every row in a list the same height — so a list that
 * mixes rows with and without a description doesn't jitter, and a scroll fold
 * lands on a row boundary.
 */
export const TYPEAHEAD_ROW_HEIGHT = {
  /** Compact (one-line) rows — vertical padding + a single text line. */
  compact: `calc({spacing.sm} * 2 + ${TYPEAHEAD_ROW_LINE_HEIGHT})`,
  /**
   * Comfortable (two-line) rows — vertical padding + the title/description gap +
   * two text lines. Rows without a description still reserve this height so the
   * list stays uniform.
   */
  comfortable: `calc({spacing.sm} * 2 + {spacing.xs} + ${TYPEAHEAD_ROW_LINE_HEIGHT} * 2)`,
} as const;

export type TypeaheadDensity = keyof typeof TYPEAHEAD_ROW_HEIGHT;

/**
 * How many rows a scrolling list shows before the fold. Comfortable lists are
 * taller per row, so they show fewer; compact lists show more.
 */
const TYPEAHEAD_VISIBLE_ROWS: Record<TypeaheadDensity, number> = {
  comfortable: 5,
  compact: 8,
};

/**
 * The height of exactly `rows` rows, for the `css` prop. Used both as a
 * `max-height` (the search dropdown shrinks to content, capping here) and as a
 * fixed `height` (the command modal is always this tall, for stable centering).
 * Comfortable rows are separated by 1px hairlines (added to the total); compact
 * rows are not.
 *
 * This measures the list *content*, so apply it to a `box-sizing: content-box`
 * element when the same element also carries a border — otherwise the border
 * eats a pixel and the last row clips.
 */
export function typeaheadListSnapHeight(
  density: TypeaheadDensity,
  rows: number = TYPEAHEAD_VISIBLE_ROWS[density],
): string {
  const separators = density === 'comfortable' ? ` + 1px * ${Math.max(0, rows - 1)}` : '';
  return `calc(${TYPEAHEAD_ROW_HEIGHT[density]} * ${rows}${separators})`;
}
