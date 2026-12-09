/**
 * Column counts the grid steps through as its container widens — the base
 * (narrowest) step first, then one per `_container*` condition. The last entry
 * is the grid's own authored `cols`, so it is supplied by the caller; the rest
 * mirror the template in `grid_component.tsx`.
 */
export const GRID_COLUMN_STEPS = [1, 2, 4] as const;

/** Where one item sits at a given step: a CSS `grid-column` / `grid-row` pair. */
export interface GridItemPlacement {
  gridColumn: string;
  gridRow: string;
}

export interface GridItemPlacementInput {
  /** The grid's authored column count — what the item's spans are relative to. */
  gridCols: number;
  /** Authored column span, in the grid's own columns. */
  cols: number;
  /** Authored row span. */
  rows: number;
  /** Authored 0-based column start, when the item pins itself. */
  x?: number;
  /** Authored 0-based row start, when the item pins itself. */
  y?: number;
}

/**
 * The item's span at a step that renders `effective` columns.
 *
 * A span is authored against the grid's own column count, so it is a
 * *proportion*: `cols: 3` of 12 is a quarter of the row and should stay a
 * quarter, not keep spanning three of the two columns a narrow container has
 * (which overflows into an auto-sized implicit track and swallows the whole
 * row). Rounded rather than floored so a span that is more than half a column
 * survives instead of collapsing, and clamped to at least one column so an item
 * never disappears.
 */
function spanAt(cols: number, gridCols: number, effective: number): number {
  const scaled = Math.round((cols * effective) / gridCols);
  return Math.min(Math.max(scaled, 1), effective);
}

/**
 * Place one item at a step rendering `min(step, gridCols)` columns.
 *
 * `x`/`y` pins address tracks that exist only where the full authored template
 * does, so they apply at that step alone; anywhere narrower the item
 * auto-places with a proportional span. Row spans are unaffected by the column
 * count and pass through as authored.
 */
export function gridItemPlacement(
  { gridCols, cols, rows, x, y }: GridItemPlacementInput,
  step: number,
): GridItemPlacement {
  const effective = Math.min(step, gridCols);
  const full = effective === gridCols;
  return {
    gridColumn:
      full && x !== undefined
        ? `${x + 1} / span ${cols}`
        : `span ${full ? cols : spanAt(cols, gridCols, effective)}`,
    gridRow: full && y !== undefined ? `${y + 1} / span ${rows}` : `span ${rows}`,
  };
}
