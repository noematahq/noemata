import type { Column as ArrowColumn, Field, Table as ArrowTable } from '@uwdata/flechette';
import { columnFromArrayWithBigIntExtraction } from '@noemata/table/big_int_extraction.ts';
import { gatherValues } from '@noemata/table/ops/_gather.ts';
import { sliceArrowColumn, takeArrowColumn } from '@noemata/table/ops/take_arrow_column.ts';
import { allocateTableArray } from '@noemata/table/table_arrays.ts';

/**
 * Returns each table column with rows selected by `indices`, preserving
 * source order and type. Every output column has one batch. Supported types
 * are gathered from Arrow buffers; other types are rebuilt from gathered
 * values.
 */
export function takeColumns(
  arrow: ArrowTable,
  indices: ArrayLike<number>,
): [string, ArrowColumn<unknown>][] {
  const selection = { indices, start: 0, length: indices.length };
  return arrow.schema.fields.map((field) => {
    const source = arrow.getChild(field.name);
    return [
      field.name,
      takeArrowColumn(source, field.type, selection) ?? rebuild(source, field, indices),
    ];
  });
}

/**
 * Returns rows `[start, end)` of every table column in one batch. Columns may
 * view source buffers where {@link sliceArrowColumn} permits. Requires
 * `0 <= start <= end <= arrow.numRows`.
 */
export function sliceColumns(
  arrow: ArrowTable,
  start: number,
  end: number,
): ArrowColumn<unknown>[] {
  return arrow.schema.fields.map((field) => {
    const source = arrow.getChild(field.name);
    const sliced = sliceArrowColumn(source, field.type, start, end);
    if (sliced !== null) {
      return sliced;
    }
    const indices = allocateTableArray(Int32Array, end - start);
    for (let index = 0; index < indices.length; index += 1) {
      indices[index] = start + index;
    }
    return rebuild(source, field, indices);
  });
}

function rebuild(
  source: ArrowColumn<unknown>,
  field: Field,
  indices: ArrayLike<number>,
): ArrowColumn<unknown> {
  return columnFromArrayWithBigIntExtraction(gatherValues(source, indices), field.type);
}
