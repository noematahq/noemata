import type { Column as ArrowColumn } from '@uwdata/flechette';
import { tableFromColumns } from '@uwdata/flechette';
import { columnFromArrayWithBigIntExtraction } from '@noemata/table/big_int_extraction.ts';
import { Table } from '@noemata/table/table.ts';
import type { ColumnMeta } from '@noemata/table/value_meta.ts';
import { memorySource } from '@noemata/table/table_source.ts';
import { gatherValues } from '@noemata/table/ops/_gather.ts';
import { taggedRowKey } from '@noemata/table/ops/_row_key.ts';

/**
 * Join keys: `[leftColumnName, rightColumnName]` pairs. Multi-key
 * joins pass multiple pairs.
 */
export type JoinKeys = readonly (readonly [string, string])[];

/**
 * Left-outer join. Rows from `left` are preserved; matching `right`
 * rows are appended row-wise. Unmatched left rows have right-side
 * columns null-filled.
 *
 * Null keys never match (SQL semantics: `NULL = NULL` is false).
 *
 * On column-name collisions, the right-hand column is renamed
 * to `<name>_right`. Per-column metadata follows the renaming.
 *
 * Table-level metadata comes from the left table and the right's is
 * dropped, matching the per-column collision rule. The left table's
 * time-context pointers need no carry, because left columns always keep
 * their names.
 *
 * Behavior on multi-match: when a left key matches multiple right
 * rows, each right match becomes its own output row (Cartesian
 * within the matched group).
 */
export function joinLeftTable(left: Table, right: Table, on: JoinKeys): Table {
  if (on.length === 0) {
    throw new Error('joinLeftTable: at least one [left, right] key pair is required');
  }
  const leftKeyCols = on.map(([leftName]) => {
    if (!left.hasColumn(leftName)) {
      throw new Error(`joinLeftTable: no column named "${leftName}" on left`);
    }
    return left.getChild(leftName).toArrow();
  });
  const rightKeyCols = on.map(([, rightName]) => {
    if (!right.hasColumn(rightName)) {
      throw new Error(`joinLeftTable: no column named "${rightName}" on right`);
    }
    return right.getChild(rightName).toArrow();
  });

  // Hash right rows by their key; nulls in the key mean "skip this row
  // from the index" (SQL: `NULL = NULL` is unknown). Keys are tagged
  // because the two sides are independent columns — see `taggedRowKey`.
  const rightIndex = new Map<string, number[]>();
  for (let i = 0; i < right.numRows; i += 1) {
    if (hasNullKey(rightKeyCols, i)) {
      continue;
    }
    const key = taggedRowKey(rightKeyCols, i);
    const bucket = rightIndex.get(key);
    if (bucket) {
      bucket.push(i);
    } else {
      rightIndex.set(key, [i]);
    }
  }

  // Walk left, recording each output row's source indices as two
  // parallel arrays (`-1` on the right for an unmatched row) rather
  // than one object per pair — the output can be far longer than
  // either input.
  const leftAt: number[] = [];
  const rightAt: number[] = [];
  for (let i = 0; i < left.numRows; i += 1) {
    const matches = hasNullKey(leftKeyCols, i)
      ? undefined
      : rightIndex.get(taggedRowKey(leftKeyCols, i));
    if (matches && matches.length > 0) {
      for (const r of matches) {
        leftAt.push(i);
        rightAt.push(r);
      }
    } else {
      leftAt.push(i);
      rightAt.push(-1);
    }
  }

  // SQL `USING`-style collapse: drop right-side join-key columns when
  // their name matches the corresponding left-side key (the values are
  // by definition identical or null for unmatched rows). All other
  // right-side columns pass through; on name collisions outside the
  // join keys, the right is suffixed with `_right`.
  const droppedRightKeys = new Set<string>();
  for (const [leftName, rightName] of on) {
    if (leftName === rightName) {
      droppedRightKeys.add(rightName);
    }
  }
  const leftFieldNames = new Set(left.names);
  const rightRenames: Record<string, string> = {};
  for (const field of right.fields()) {
    if (droppedRightKeys.has(field.name)) {
      continue;
    }
    if (leftFieldNames.has(field.name)) {
      rightRenames[field.name] = `${field.name}_right`;
    }
  }

  const outCols: [string, ArrowColumn<unknown>][] = [];

  for (const field of left.fields()) {
    const source = left.getChild(field.name).toArrow();
    const values = gatherValues(source, leftAt);
    outCols.push([field.name, columnFromArrayWithBigIntExtraction(values, field.type)]);
  }
  for (const field of right.fields()) {
    if (droppedRightKeys.has(field.name)) {
      continue;
    }
    const source = right.getChild(field.name).toArrow();
    const values = gatherValues(source, rightAt);
    const outName = rightRenames[field.name] ?? field.name;
    outCols.push([outName, columnFromArrayWithBigIntExtraction(values, field.type)]);
  }

  const nextColumnMeta: Record<string, ColumnMeta> = { ...left.columnMeta };
  for (const [name, meta] of Object.entries(right.columnMeta)) {
    if (droppedRightKeys.has(name)) {
      continue;
    }
    nextColumnMeta[rightRenames[name] ?? name] = meta;
  }

  return Table.fromArrow(tableFromColumns(outCols))
    .withMeta(left.meta)
    .withColumnMeta(nextColumnMeta)
    .withSource(memorySource([left.source, right.source]));
}

/**
 * Probe a join-key tuple for null cells. SQL `NULL = NULL` is unknown,
 * so any null key disqualifies the row from the hash index — this
 * differs from `groupby` / `dedupe`, which collapse nulls into their
 * own bucket via {@link taggedRowKey}.
 */
function hasNullKey(cols: readonly ArrowColumn<unknown>[], rowIndex: number): boolean {
  for (let k = 0; k < cols.length; k += 1) {
    const v = cols[k].at(rowIndex);
    if (v === null || v === undefined) {
      return true;
    }
  }
  return false;
}
