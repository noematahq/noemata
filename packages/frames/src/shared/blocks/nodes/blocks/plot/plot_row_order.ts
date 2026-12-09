import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { Table } from '@noemata/table/table.ts';
import type { OrderbyKey } from '@noemata/table/ops/orderby.ts';
import { markSeriesColumn } from './mark_series_column.ts';
import {
  pathMarkDomainAxis,
  STACKING_MARK_TYPES,
  type ElementMark,
  type ElementMarkType,
} from './marks/mark.ts';

/**
 * Orders a mark's rows so its shape can't depend on what order the query
 * happened to return — a `GROUP BY` has no inherent row order, and Observable
 * Plot reads rows in data order. Two things follow from an arbitrary one:
 *
 * - A path mark (line, area) traces its points in row order, so it zigzags
 *   back and forth across its domain axis instead of sweeping across it once.
 * - A stack accumulates in row order within each domain position, so a series
 *   lands on a different layer at every position.
 *
 * Sorting by `[domain, series]` settles both: the path follows the domain axis,
 * and every domain position lists its series in the same order, so a series
 * keeps one layer throughout. A mark that is neither drawn as a path nor
 * stacked (a dot, a heatmap cell) has no row order to fix and passes through,
 * as does a table that already sorts that way (`orderby` returns it untouched).
 *
 * `colorDomain` is the colour scale's resolved domain, and it is what makes the
 * stack read the way the legend does: a series' layer is its position there,
 * not its collation. Absent one, Plot derives an ascending domain itself, which
 * is what sorting on the values gives — so the two agree either way.
 *
 * The counterpart to {@link densifyMarkTable}: both make a mark's table say
 * what the renderer needs, once per data change, rather than leaving each
 * consumer to re-derive it.
 */
export function orderMarkTable(
  table: Table,
  mark: ElementMark,
  colorDomain?: readonly (string | number)[],
): Table {
  const { type, value } = fromExternalVariant(mark) as {
    type: ElementMarkType;
    value: Record<string, unknown>;
  };
  // Plot resolves a mark's series (`z`) from `z`, then `fill`, then `stroke`.
  const series = typeof value.z === 'string' ? value.z : markSeriesColumn(mark);
  const domainAxis = pathMarkDomainAxis(type);
  const keys: (string | OrderbyKey)[] = [
    ...(domainAxis === undefined ? [] : [value[domainAxis]]),
    ...(STACKING_MARK_TYPES.has(type) ? [series] : []),
  ]
    .filter(
      // A channel naming a column the table doesn't have is a chart that won't
      // draw either way; ordering shouldn't turn that into a thrown block error.
      (column): column is string => typeof column === 'string' && table.hasColumn(column),
    )
    .map((column) =>
      column === series && colorDomain !== undefined ? { column, values: colorDomain } : column,
    );
  return table.orderby(keys);
}
