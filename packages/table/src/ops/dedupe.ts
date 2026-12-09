import type { Column as FlechetteColumn } from '@uwdata/flechette';
import type { Table } from '@noemata/table/table.ts';
import { rowKey } from '@noemata/table/ops/_row_key.ts';

/**
 * Remove duplicate rows. When `keys` is empty (or omitted), the
 * entire row signature is used. Null cells participate in key
 * comparison literally — two nulls in the same key column compare
 * equal (SQL `DISTINCT` collapses nulls into one group, same here).
 *
 * Order-preserving: the first occurrence of each unique key is
 * retained.
 */
export function dedupeTable(table: Table, keys?: readonly string[]): Table {
  const keyNames = keys && keys.length > 0 ? keys : table.names;
  const keyCols: FlechetteColumn<unknown>[] = keyNames.map((name) =>
    table.getChild(name).toArrow(),
  );
  const numRows = table.numRows;
  const keep: number[] = [];
  const seen = new Set<unknown>();
  for (let i = 0; i < numRows; i += 1) {
    const key = rowKey(keyCols, i);
    if (!seen.has(key)) {
      seen.add(key);
      keep.push(i);
    }
  }
  if (keep.length === numRows) {
    return table;
  }
  return table.take(keep);
}
