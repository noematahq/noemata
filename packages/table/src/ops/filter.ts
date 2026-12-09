import type { Column as FlechetteColumn } from '@uwdata/flechette';
import type { Column } from '@noemata/table/column.ts';
import type { Table } from '@noemata/table/table.ts';

/**
 * Per-row predicate. Receives a row object (column name → cell value)
 * and the row index. Truthy returns keep the row; falsy / null /
 * undefined drop it (SQL `WHERE` semantics).
 */
type FilterPredicateFn = (row: Record<string, unknown>, index: number) => unknown;

/**
 * Filter input: a per-row callable, or a pre-built boolean
 * {@link Column} (one cell per row). Only cells that are strictly
 * `=== true` keep the row.
 */
export type FilterPredicate = FilterPredicateFn | Column<unknown>;

/**
 * Filter rows. Null-or-false predicate values drop the row.
 */
export function filterTable(table: Table, predicate: FilterPredicate): Table {
  const numRows = table.numRows;
  const keep =
    typeof predicate === 'function'
      ? collectKeepFromFn(table, predicate)
      : collectKeepFromColumn(predicate.toArrow(), numRows);

  if (keep.length === numRows) {
    return table;
  }
  return table.take(keep);
}

function collectKeepFromColumn(col: FlechetteColumn<unknown>, numRows: number): number[] {
  const keep: number[] = [];
  for (let i = 0; i < numRows; i += 1) {
    if (col.at(i) === true) keep.push(i);
  }
  return keep;
}

function collectKeepFromFn(table: Table, fn: FilterPredicateFn): number[] {
  const keep: number[] = [];
  let i = 0;
  for (const row of table) {
    if (fn(row, i)) keep.push(i);
    i += 1;
  }
  return keep;
}
