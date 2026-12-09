import type {
  InMemoryExpression,
  InMemoryScalar,
  InMemoryWindowColumn,
} from '@noemata/sql/plan/query_plan.ts';
import type { Table } from '@noemata/table/table.ts';
import { appendInMemoryColumns } from './append_in_memory_columns.ts';
import {
  createInMemoryScalarAccumulator,
  type InMemoryAggregateAccumulator,
} from './in_memory_aggregate_accumulator.ts';
import { inMemoryColumnWriter } from './in_memory_column_writer.ts';
import { compareUTF8 } from './in_memory_utf8_order.ts';
import type { InMemoryPlanProgram, PreparedInMemoryExpression } from './in_memory_plan_program.ts';

/**
 * Append every window-computed column to `table`. Each column is
 * materialized in one pass: rows are grouped by the partition key, sorted
 * within the partition by the ORDER BY items, then the window value is
 * evaluated per row in the sorted order — the executor writes it back at the
 * row's original index so the output aligns with the input rows.
 */
export function executeInMemoryWindow(
  table: Table,
  operation: { columns: readonly InMemoryWindowColumn<number>[]; strings: 'utf8' | 'utf16' },
  program: InMemoryPlanProgram,
): Table {
  const newColumns = program.scope(table, (prepare) =>
    operation.columns.map((column) =>
      materialize(column, table.numRows, operation.strings, prepare),
    ),
  );
  return appendInMemoryColumns(table, operation.columns, newColumns, program);
}

function materialize(
  column: InMemoryWindowColumn<number>,
  numRows: number,
  strings: 'utf8' | 'utf16',
  prepare: (expression: InMemoryExpression<number>) => PreparedInMemoryExpression,
) {
  const partitionReaders = column.partition_by.map((expression) => prepare(expression).reader);
  const orderReaders = column.order_by.map((item) => ({
    read: prepare(item.expression).reader,
    desc: item.desc,
  }));
  const partitions = partitionRows(numRows, partitionReaders);
  const compare = compareRows(orderReaders, strings);
  const values: (InMemoryScalar | bigint)[] = new Array(numRows).fill(null);
  const accumulator = windowAccumulator(column);
  const read =
    accumulator === undefined || accumulator.expression === null
      ? () => null
      : prepare(accumulator.expression).reader;
  for (const rows of partitions.values()) {
    if (compare !== undefined) {
      rows.sort(compare);
    }
    if (accumulator === undefined) {
      for (let index = 0; index < rows.length; index += 1) {
        values[rows[index]!] = BigInt(index + 1);
      }
      continue;
    }
    // Without ORDER BY an aggregate window covers the whole partition. With
    // ORDER BY the default frame is `RANGE BETWEEN UNBOUNDED PRECEDING AND
    // CURRENT ROW`: a running aggregate where rows that compare equal (peers)
    // share the value at the end of their peer group.
    let state = accumulator.initial;
    let start = 0;
    while (start < rows.length) {
      let end = start + 1;
      while (
        end < rows.length &&
        (compare === undefined || compare(rows[start]!, rows[end]!) === 0)
      ) {
        end += 1;
      }
      for (let index = start; index < end; index += 1) {
        state = accumulator.update(state, read(rows[index]!));
      }
      const result = accumulator.finish(state);
      for (let index = start; index < end; index += 1) {
        values[rows[index]!] = result;
      }
      start = end;
    }
  }
  const writer = inMemoryColumnWriter(column.type, numRows);
  for (const value of values) {
    writer.add(value);
  }
  return writer.finish();
}

/**
 * The aggregate accumulator for a `count` or `sum` window, shared with GROUP BY
 * aggregation; `undefined` for `row_number`. A window `sum` over no values is
 * NULL, as in ClickHouse.
 */
function windowAccumulator(
  column: InMemoryWindowColumn<number>,
): InMemoryAggregateAccumulator<InMemoryScalar> | undefined {
  const { value, type, output } = column;
  if ('count' in value) {
    return createInMemoryScalarAccumulator({ count: value.count, type, output });
  }
  if ('sum' in value) {
    return createInMemoryScalarAccumulator({
      sum: { expression: value.sum.expression, empty: null },
      type,
      output,
    });
  }
  return undefined;
}

/**
 * Group row indices by their partition-column values into a flat array of
 * per-partition row arrays. Uses a nested `Map<primitive, Node>` trie
 * (`InMemoryScalar` primitives — `null`, `bigint`, `number`, `boolean`,
 * `string` — compare with `===` on Map keys), so no per-row string key is
 * materialized. The single-partition case (no partition columns) returns
 * one array containing every row index.
 */
function partitionRows(
  numRows: number,
  readers: readonly ((row: number) => InMemoryScalar)[],
): number[][] {
  if (readers.length === 0) {
    const rows: number[] = new Array(numRows);
    for (let row = 0; row < numRows; row += 1) {
      rows[row] = row;
    }
    return [rows];
  }
  type Node = number[] | Map<InMemoryScalar, Node>;
  const root: Map<InMemoryScalar, Node> = new Map();
  for (let row = 0; row < numRows; row += 1) {
    let node: Map<InMemoryScalar, Node> = root;
    for (let index = 0; index < readers.length - 1; index += 1) {
      const key = readers[index]!(row);
      let next = node.get(key);
      if (next === undefined || Array.isArray(next)) {
        next = new Map();
        node.set(key, next);
      }
      node = next;
    }
    const leafKey = readers[readers.length - 1]!(row);
    let rows = node.get(leafKey);
    if (rows === undefined || !Array.isArray(rows)) {
      rows = [];
      node.set(leafKey, rows);
    }
    rows.push(row);
  }
  const partitions: number[][] = [];
  collectLeaves(root, partitions);
  return partitions;
}

function collectLeaves(
  node: Map<InMemoryScalar, number[] | Map<InMemoryScalar, unknown>>,
  into: number[][],
): void {
  for (const value of node.values()) {
    if (Array.isArray(value)) {
      into.push(value);
    } else {
      collectLeaves(value as Map<InMemoryScalar, number[] | Map<InMemoryScalar, unknown>>, into);
    }
  }
}

function compareRows(
  readers: readonly { read: (row: number) => InMemoryScalar; desc: boolean }[],
  strings: 'utf8' | 'utf16',
): ((a: number, b: number) => number) | undefined {
  if (readers.length === 0) {
    return undefined;
  }
  return (a, b) => {
    for (const { read, desc } of readers) {
      const va = read(a);
      const vb = read(b);
      // Nulls last for ASC, first for DESC — matching ClickHouse's default
      // and the frames sort behavior.
      if (va === null && vb === null) {
        continue;
      }
      if (va === null) {
        return desc ? -1 : 1;
      }
      if (vb === null) {
        return desc ? 1 : -1;
      }
      let ordering: number;
      if (strings === 'utf8' && typeof va === 'string' && typeof vb === 'string') {
        ordering = compareUTF8(va, vb);
      } else if (typeof va === 'bigint' || typeof vb === 'bigint') {
        // Cross-type numeric compare goes through bigint when either side
        // is bigint; JS `<`/`>` on mixed bigint/number throws.
        const ab = typeof va === 'bigint' ? va : BigInt(va as number);
        const bb = typeof vb === 'bigint' ? vb : BigInt(vb as number);
        ordering = ab < bb ? -1 : ab > bb ? 1 : 0;
      } else {
        ordering =
          (va as number | string | boolean) < (vb as number | string | boolean)
            ? -1
            : (va as number | string | boolean) > (vb as number | string | boolean)
              ? 1
              : 0;
      }
      if (ordering !== 0) {
        return desc ? -ordering : ordering;
      }
    }
    return 0;
  };
}
