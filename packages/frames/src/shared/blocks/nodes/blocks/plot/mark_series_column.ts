import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { MarkWithDataTable } from './mark_with_data_table.ts';
import type { ElementMark } from './marks/mark.ts';

/**
 * The data column that carries a mark's series identity — the `fill`/`stroke`
 * channel when it names a column (a string), which is exactly the column Plot
 * builds its categorical colour domain from. A literal colour (`{ literal }`)
 * or absent channel means the mark is a single unlabelled series with no legend
 * entry, so it has no series column.
 *
 * Note this names the channel column whether or not it's categorical — a
 * continuous colour encoding (a numeric measure) also lives on `fill`. Callers
 * that care about discreteness (the legend, selection) gate on Plot's captured
 * colour scale type instead.
 *
 * In view-table mode a channel is selected value-as-name (see `buildMarkQuery`),
 * so this returns the channel's expression text — the same identifier a view
 * scalar binding is keyed by, which is what makes a legend series resolvable to a
 * filterable view column.
 */
export function markSeriesColumn(mark: ElementMark): string | undefined {
  const { value } = fromExternalVariant(mark);
  const opts = value as Record<string, unknown>;
  if (typeof opts.fill === 'string') {
    return opts.fill;
  }
  if (typeof opts.stroke === 'string') {
    return opts.stroke;
  }
  return undefined;
}

/**
 * The one series column a plot's marks agree on, or `undefined` when they
 * disagree (more than one) or none carries a series channel — the condition for
 * a plot having a single categorical colour domain at all. Callers then differ
 * only in what they do with it: read its values for a shared scale, or gate it
 * on being a filterable view column for the legend's quick actions.
 */
export function soleSeriesColumn(marksWithData: readonly MarkWithDataTable[]): string | undefined {
  const columns = new Set<string>();
  for (const { mark } of marksWithData) {
    const column = markSeriesColumn(mark);
    if (column !== undefined) {
      columns.add(column);
    }
  }
  if (columns.size !== 1) {
    return undefined;
  }
  const [column] = columns;
  return column;
}
