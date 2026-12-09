import type { Column as ArrowColumn, DataType } from '@uwdata/flechette';
import { tableFromColumns } from '@uwdata/flechette';
import { columnFromArrayWithBigIntExtraction } from '@noemata/table/big_int_extraction.ts';
import { Table } from '@noemata/table/table.ts';
import type { ColumnMeta } from '@noemata/table/value_meta.ts';
import { memorySource } from '@noemata/table/table_source.ts';

/**
 * Cartesian product of two tables. Output has `left.numRows *
 * right.numRows` rows; left rows iterate slower (outer loop) so the
 * output is `[L0×R0, L0×R1, ..., L1×R0, ...]`.
 *
 * On column-name collisions, the right-hand column is renamed to
 * `<name>_right`. Per-column metadata follows the renaming.
 *
 * Table-level metadata comes from the left table and the right's is
 * dropped, matching the per-column collision rule. The left table's
 * time-context pointers need no carry, because left columns always keep
 * their names.
 */
export function crossTable(left: Table, right: Table): Table {
  const ln = left.numRows;
  const rn = right.numRows;

  const leftNames = new Set(left.names);
  const rightRenames: Record<string, string> = {};
  for (const field of right.fields()) {
    if (leftNames.has(field.name)) {
      rightRenames[field.name] = `${field.name}_right`;
    }
  }

  const cols: [string, ArrowColumn<unknown>][] = [];

  for (const field of left.fields()) {
    const src = left.getChild(field.name).toArrow();
    cols.push([field.name, expandLeft(src, field.type, ln, rn)]);
  }
  for (const field of right.fields()) {
    const src = right.getChild(field.name).toArrow();
    const outName = rightRenames[field.name] ?? field.name;
    cols.push([outName, expandRight(src, field.type, ln, rn)]);
  }

  const nextColumnMeta: Record<string, ColumnMeta> = { ...left.columnMeta };
  for (const [name, meta] of Object.entries(right.columnMeta)) {
    nextColumnMeta[rightRenames[name] ?? name] = meta;
  }

  return Table.fromArrow(tableFromColumns(cols))
    .withMeta(left.meta)
    .withColumnMeta(nextColumnMeta)
    .withSource(memorySource([left.source, right.source]));
}

/**
 * Repeat each left-side cell `rn` times consecutively: `[L0,L0,..., L1,L1,...]`.
 */
function expandLeft(
  src: ArrowColumn<unknown>,
  type: DataType,
  ln: number,
  rn: number,
): ArrowColumn<unknown> {
  const out: unknown[] = new Array(ln * rn);
  for (let i = 0; i < ln; i += 1) {
    const v = src.at(i);
    const base = i * rn;
    for (let j = 0; j < rn; j += 1) {
      out[base + j] = v;
    }
  }
  return columnFromArrayWithBigIntExtraction(out, type);
}

/**
 * Tile right-side cells `ln` times: `[R0,R1,...,R0,R1,...]`.
 */
function expandRight(
  src: ArrowColumn<unknown>,
  type: DataType,
  ln: number,
  rn: number,
): ArrowColumn<unknown> {
  const cached: unknown[] = new Array(rn);
  for (let j = 0; j < rn; j += 1) {
    cached[j] = src.at(j);
  }
  const out: unknown[] = new Array(ln * rn);
  for (let i = 0; i < ln; i += 1) {
    const base = i * rn;
    for (let j = 0; j < rn; j += 1) {
      out[base + j] = cached[j];
    }
  }
  return columnFromArrayWithBigIntExtraction(out, type);
}
