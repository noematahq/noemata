import type { Column as ArrowColumn, Table as ArrowTable } from '@uwdata/flechette';
import { tableFromColumns } from '@uwdata/flechette';
import { columnFromArrayWithBigIntExtraction } from '@noemata/table/big_int_extraction.ts';

/** Aligns an Arrow table's record batches across all columns. */
export function alignArrowBatches(arrow: ArrowTable): ArrowTable {
  if (batchesAligned(arrow.children)) {
    return arrow;
  }
  const cols = arrow.schema.fields.map((field): [string, ArrowColumn<unknown>] => [
    field.name,
    arrow.getChild(field.name),
  ]);
  const aligned = cols.map(([name, col]): [string, ArrowColumn<unknown>] =>
    col.data.length === 1
      ? [name, col]
      : [name, columnFromArrayWithBigIntExtraction(Array.from(col), col.type)],
  );
  return tableFromColumns(aligned);
}

/** Whether every column splits its rows into record batches of the same lengths. */
function batchesAligned(columns: readonly ArrowColumn<unknown>[]): boolean {
  const [first] = columns;
  if (first === undefined) {
    return true;
  }
  for (const column of columns) {
    if (column.data.length !== first.data.length) {
      return false;
    }
    for (let batch = 0; batch < column.data.length; batch += 1) {
      if (column.data[batch]!.length !== first.data[batch]!.length) {
        return false;
      }
    }
  }
  return true;
}
