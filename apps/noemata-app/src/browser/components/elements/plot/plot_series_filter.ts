import type { MarkWithDataTable } from '@noemata/frames/shared/blocks/nodes/blocks/plot/mark_with_data_table.ts';
import { markSeriesColumn } from '@noemata/frames/shared/blocks/nodes/blocks/plot/mark_series_column.ts';

/**
 * Reconcile a persisted selection against the current series `domain`: drop
 * labels no longer present (the series set can change when data refreshes), and
 * collapse "none left" or "the whole domain" back to the `null` ("all selected")
 * sentinel. Returns `null` when everything should render, else the valid subset.
 *
 * Keeping this the single source of truth for "what is selected" means a stale
 * selection can never filter every row away (a blank chart) or be miscounted as
 * full when it still holds a since-removed label.
 */
export function effectiveSelection(
  selected: ReadonlySet<string> | null,
  domain: readonly string[],
): ReadonlySet<string> | null {
  if (selected === null) {
    return null;
  }
  const valid = new Set<string>();
  for (const label of selected) {
    if (domain.includes(label)) {
      valid.add(label);
    }
  }
  return valid.size === 0 || valid.size === domain.length ? null : valid;
}

/**
 * Keep only rows whose series is in `selected`, so the rendered marks carry just
 * those series and Plot's positional domains tighten to fit. Marks with no
 * series column (a single unlabelled series) pass through untouched; marks left
 * with no rows are dropped so they don't render bare axes.
 *
 * The keep mask is built by scanning the series column directly — the same read
 * Plot's colour scale uses — rather than via a row-predicate `filter`, which
 * would materialize a full record per row just to read one column. This keeps
 * the membership test consistent with the domain and avoids that per-row cost on
 * wide tables.
 */
export function filterMarksToSelection(
  marks: MarkWithDataTable[],
  selected: ReadonlySet<string>,
): MarkWithDataTable[] {
  const result: MarkWithDataTable[] = [];
  for (const entry of marks) {
    const { mark, table } = entry;
    const column = markSeriesColumn(mark);
    if (!column || !table.hasColumn(column)) {
      result.push(entry);
      continue;
    }
    const keep: number[] = [];
    let index = 0;
    for (const value of table.getChild(column)) {
      // TODO: null-series rows have no legend entry, so they render under "all"
      // but drop under any subset (and can't be re-selected). Decide on a stable
      // treatment — likely a synthetic "(none)" legend entry that toggles them.
      if (value != null && selected.has(String(value))) {
        keep.push(index);
      }
      index += 1;
    }
    if (keep.length === table.numRows) {
      result.push(entry);
    } else if (keep.length > 0) {
      result.push({ mark, table: table.take(keep) });
    }
  }
  return result;
}
