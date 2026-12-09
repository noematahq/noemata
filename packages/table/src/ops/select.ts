import type { Column } from '@noemata/table/column.ts';
import { Table } from '@noemata/table/table.ts';

/**
 * Project a table to only the named columns, in the order given.
 * Throws if any name is missing. Per-column metadata, types, and
 * {@link Column} identity follow the surviving columns (see
 * {@link Table.fromColumns}); a time-context pointer at a dropped column
 * is pruned by the {@link Table} constructor, and the row order keeps the
 * keys before the first dropped key column.
 */
export function selectTable(table: Table, names: readonly string[]): Table {
  return Table.fromColumns(
    names.map((name): [string, Column] => [name, table.getChild(name)]),
    table.meta,
    table.ordering,
  );
}
