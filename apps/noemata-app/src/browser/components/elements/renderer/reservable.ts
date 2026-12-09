/**
 * Element types that persist and recall their settled height (keyed by stable
 * node id, via `use_reservations`). On the next load the renderer holds that
 * `min-height` so the slot keeps its footprint while the block is loading,
 * empty, or revalidating — no collapse-then-expand jump, no sibling reflow.
 * The settled height is measured once on settle; transient renders opt out of
 * measurement via `data-reserve-skip` (see `BlockEmptyState`).
 *
 * This covers blocks whose height is **content-driven** — they'd otherwise
 * collapse to a short skeleton/empty before their content paints: a layout
 * container that stays committed while its data-bound descendants are still
 * empty (`@element/grid`). Under the stale-first model a loading leaf renders a
 * sized skeleton rather than being coalesced to nothing, so reserving at the
 * leaf is now both possible and what makes its first-load skeleton and empty
 * state match.
 *
 * **Height-filling** blocks (table/plot/treemap/waterfall/graph, root
 * `height:100%`) are deliberately NOT here: a `min-height` wrapper can't give a
 * definite height to a `height:100%` child, so they take their size from their
 * container instead — which reserves (the grid cell) — and their skeleton/empty
 * fill it with `height:100%`. The table fills + scrolls its own body in any
 * definite-height container (a grid cell, a sized box) and sizes to its rows in
 * an auto-height stack; it deliberately forgoes height-recall so it can fill.
 */
const RESERVABLE_TYPES = new Set<string>(['@element/grid']);

/** Whether a node reserves and recalls its settled height. */
export function isReservable(type: string): boolean {
  return RESERVABLE_TYPES.has(type);
}
