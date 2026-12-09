/** One candidate tooltip row: an entry, its value, and where it sits in the readout. */
export interface TooltipCandidateRow {
  /** The entry's own value — stable row identity, which a formatted label isn't. */
  key: string;
  /** Row label — the entry rendered as its axis renders it. */
  label: string;
  /** Pixel position along the readout's axis — its display order, leading edge first. */
  position: number;
  /** The reading, or `null` for an absent one (an empty heatmap cell). */
  value: number | null;
  /** Whether the pointer is on this entry. */
  hovered: boolean;
}

/**
 * The rows one chart tooltip shows: every entry holding a value (plus whichever
 * the pointer is on, empty or not), in axis order. A readout longer than `topN`
 * keeps its **largest** entries — the shape of the distribution — and always the
 * hovered one, reporting the rest as a count.
 *
 * Shared by the heatmap crosshair (bands of the hovered column) and the bar
 * tooltip (segments of the hovered band).
 */
export function selectTooltipRows(
  rows: readonly TooltipCandidateRow[],
  topN: number,
): { shown: TooltipCandidateRow[]; hidden: number } {
  const ordered = rows
    .filter((row) => row.value !== null || row.hovered)
    .sort((a, b) => a.position - b.position);
  if (topN <= 0) {
    return { shown: [], hidden: ordered.length };
  }
  if (ordered.length <= topN) {
    return { shown: ordered, hidden: 0 };
  }
  const ranked = [...ordered].sort((a, b) => (b.value ?? -Infinity) - (a.value ?? -Infinity));
  const keep = new Set(ranked.slice(0, topN));
  const hovered = ordered.find((row) => row.hovered);
  if (hovered && !keep.has(hovered)) {
    keep.delete(ranked[topN - 1]);
    keep.add(hovered);
  }
  const shown = ordered.filter((row) => keep.has(row));
  return { shown, hidden: ordered.length - shown.length };
}
