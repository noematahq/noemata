import { Table as FlechetteTable } from '@uwdata/flechette';
import { Table } from '@noemata/table/table.ts';
import { sliceColumns } from '@noemata/table/ops/take_columns.ts';

/**
 * Returns rows `[start, end)` of the table. Indices clamp to `[0, numRows]`;
 * `end` defaults to `numRows`. Negative or inverted ranges return an empty
 * table. The full range returns `table`.
 *
 * Preserves table metadata, per-column metadata, and ordering.
 */
export function sliceTable(table: Table, start = 0, end?: number): Table {
  const n = table.numRows;
  const lo = Math.max(0, Math.min(start, n));
  const hi = Math.max(lo, Math.min(end ?? n, n));
  if (lo === 0 && hi === n) {
    return table;
  }
  const arrow = table.toArrow();
  return Table.fromArrow(
    new FlechetteTable(arrow.schema, sliceColumns(arrow, lo, hi)),
    table.meta,
    table.columnMeta,
    table.ordering,
  );
}
