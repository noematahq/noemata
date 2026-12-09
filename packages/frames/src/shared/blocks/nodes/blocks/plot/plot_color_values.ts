import type { MarkWithDataTable } from './mark_with_data_table.ts';
import { soleSeriesColumn } from './mark_series_column.ts';

/**
 * The distinct categorical colour values a plot draws, for a shared colour scale
 * to pool. Returns them only when the marks agree on exactly one series
 * (fill/stroke) column — the same column Plot builds its categorical colour
 * domain from. Unlike `seriesFilter`, the synthetic fold column
 * (`__series`) is *included*: a folded multi-series plot still has a categorical
 * colour domain worth sharing (its series labels), it just can't be turned into
 * a query filter.
 *
 * Ambiguous (more than one series column across marks) or colourless marks yield
 * `[]`, so the caller keeps its uncoordinated scale.
 */
export function plotColorValues(marksWithData: readonly MarkWithDataTable[]): string[] {
  const column = soleSeriesColumn(marksWithData);
  if (column === undefined) {
    return [];
  }

  const values = new Set<string>();
  for (const { table } of marksWithData) {
    const child = table.tryGetChild(column);
    if (!child) {
      continue;
    }
    for (const value of child) {
      if (value !== null && value !== undefined) {
        values.add(String(value));
      }
    }
  }
  return [...values];
}
