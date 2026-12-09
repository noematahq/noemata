import type { Column as ArrowColumn } from '@uwdata/flechette';
import type { Table } from '@noemata/table/table.ts';
import { rowKey } from '@noemata/table/ops/_row_key.ts';

/**
 * Result of partitioning a table by key columns. Hand to
 * {@link rollupTable} to aggregate per-group.
 *
 * Null cells in key columns form their own bucket (SQL semantics:
 * `GROUP BY` collapses nulls into a single group).
 *
 * Insertion-ordered: group keys appear in the order their first row
 * appears in the source.
 */
export interface GroupedTable {
  readonly source: Table;
  readonly keys: readonly string[];
  /**
   * For each group: the key tuple as observed (in source order) and
   * the ascending indices of the rows it contains. The indices of every
   * group are views of one buffer.
   */
  readonly groups: readonly {
    readonly key: readonly unknown[];
    readonly indices: Int32Array;
  }[];
}

export function groupbyTable(table: Table, keys: readonly string[]): GroupedTable {
  if (keys.length === 0) {
    throw new Error('groupbyTable: at least one key column is required');
  }
  const cols: ArrowColumn<unknown>[] = keys.map((name) => table.getChild(name).toArrow());
  // The two passes are separate functions. V8 recompiled a single function
  // holding both loops about ten times in its first hundred calls.
  return { source: table, keys, groups: groupRows(assignGroups(cols, table.numRows)) };
}

/** Each row's group, and each group's key tuple and row count, in order of first appearance. */
interface GroupAssignment {
  readonly keys: readonly unknown[][];
  readonly counts: readonly number[];
  readonly groupOf: Int32Array;
}

function assignGroups(cols: readonly ArrowColumn<unknown>[], n: number): GroupAssignment {
  const lookup = new Map<unknown, number>();
  const keys: unknown[][] = [];
  const counts: number[] = [];
  const groupOf = new Int32Array(n);
  for (let i = 0; i < n; i += 1) {
    const key = rowKey(cols, i);
    let group = lookup.get(key);
    if (group === undefined) {
      group = keys.length;
      lookup.set(key, group);
      keys.push(cols.map((c) => c.at(i)));
      counts.push(0);
    }
    groupOf[i] = group;
    counts[group] += 1;
  }
  return { keys, counts, groupOf };
}

/** Lists each group's rows in ascending order, in one buffer ordered by group. */
function groupRows({ keys, counts, groupOf }: GroupAssignment): GroupedTable['groups'] {
  // The position of each group's next row in `rows`.
  const next = new Int32Array(keys.length);
  let start = 0;
  for (let group = 0; group < keys.length; group += 1) {
    next[group] = start;
    start += counts[group];
  }
  const rows = new Int32Array(groupOf.length);
  const groups = keys.map((key, group) => ({
    key,
    indices: rows.subarray(next[group], next[group] + counts[group]),
  }));
  for (let i = 0; i < groupOf.length; i += 1) {
    const group = groupOf[i];
    rows[next[group]] = i;
    next[group] += 1;
  }
  return groups;
}
