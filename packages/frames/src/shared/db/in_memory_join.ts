import { type Column, columnFromValues, field, Table as ArrowTable, Type } from '@uwdata/flechette';
import type { InMemoryJoin, InMemoryScalar } from '@noemata/sql/plan/query_plan.ts';
import { Table } from '@noemata/table/table.ts';
import type { ColumnMeta } from '@noemata/table/value_meta.ts';
import { allocateTableArray, resizeTableArray } from '@noemata/table/table_arrays.ts';
import { CarriedColumnMeta } from './in_memory_column_meta.ts';
import { inMemoryField } from './in_memory_arrow_type.ts';
import { inMemoryColumnWriter } from './in_memory_column_writer.ts';
import { InMemoryKeyTrie } from './in_memory_key_trie.ts';
import { inMemoryJoinKey } from './in_memory_value_key.ts';
import type { InMemoryJoinMatch, InMemoryPlanProgram } from './in_memory_plan_program.ts';

/** Hash equality keys, evaluate the full ON predicate, then emit unmatched outer rows. */
export function executeInMemoryJoin(
  operation: InMemoryJoin<number>,
  left: Table,
  right: Table,
  program: InMemoryPlanProgram,
): Table {
  return program.join(operation.predicate, left, right, (match) =>
    joinTables(operation, left, right, match),
  );
}

function joinTables(
  operation: InMemoryJoin<number>,
  left: Table,
  right: Table,
  match: InMemoryJoinMatch | null,
): Table {
  const leftColumns = left.toArrow().children;
  const rightColumns = right.toArrow().children;
  const outerRight = operation.kind === 'right' || operation.kind === 'full';
  const positions = new JoinPositions(left.numRows + (outerRight ? right.numRows : 0));
  matchRows(operation, leftColumns, rightColumns, left.numRows, right.numRows, match, positions);
  return joinedTable(
    operation,
    leftColumns,
    rightColumns,
    positions,
    joinedColumnMeta(operation, left, right).meta,
  );
}

/**
 * Returns metadata for each join output column from its corresponding input
 * column.
 */
function joinedColumnMeta(
  operation: InMemoryJoin<number>,
  left: Table,
  right: Table,
): CarriedColumnMeta {
  const carried = new CarriedColumnMeta();
  const leftNames = left.names;
  const rightNames = right.names;
  operation.columns.forEach(({ ref }, index) => {
    if (index < leftNames.length) {
      carried.carry(left, leftNames[index]!, ref);
    } else {
      carried.carry(right, rightNames[index - leftNames.length]!, ref);
    }
  });
  return carried;
}

/** Adds matching row pairs and the NULL-extended rows required by an outer join. */
function matchRows(
  operation: InMemoryJoin<number>,
  leftColumns: readonly Column<unknown>[],
  rightColumns: readonly Column<unknown>[],
  leftRows: number,
  rightRows: number,
  match: InMemoryJoinMatch | null,
  positions: JoinPositions,
): void {
  // Without equality keys every right row is a candidate, in row order.
  const index =
    operation.keys.length === 0 ? null : new JoinIndex(operation, rightColumns, rightRows);
  const leftKeys = operation.keys.map(({ left }) => leftColumns[left]!);
  /** 1 for each right row that matched a left row; allocated only for RIGHT and FULL joins. */
  const matchedRight =
    operation.kind === 'right' || operation.kind === 'full'
      ? allocateTableArray(Uint8Array, rightRows)
      : null;
  for (let row = 0; row < leftRows; row += 1) {
    let matched = false;
    for (
      let candidate = index === null ? (rightRows > 0 ? 0 : -1) : index.first(leftKeys, row);
      candidate >= 0;
      candidate =
        index === null ? (candidate + 1 < rightRows ? candidate + 1 : -1) : index.next[candidate]!
    ) {
      if (match !== null && !match(row, candidate)) {
        continue;
      }
      matched = true;
      if (matchedRight !== null) {
        matchedRight[candidate] = 1;
      }
      positions.add(row, candidate);
    }
    if (!matched && (operation.kind === 'left' || operation.kind === 'full')) {
      positions.add(row, -1);
    }
  }
  if (matchedRight !== null) {
    for (let row = 0; row < rightRows; row += 1) {
      if (matchedRight[row] === 0) {
        positions.add(-1, row);
      }
    }
  }
}

function joinedTable(
  operation: InMemoryJoin<number>,
  leftColumns: readonly Column<unknown>[],
  rightColumns: readonly Column<unknown>[],
  positions: JoinPositions,
  columnMeta: Record<string, ColumnMeta> | undefined,
): Table {
  const length = positions.length;
  return Table.fromArrow(
    new ArrowTable(
      {
        fields: operation.columns.map((column, index) => {
          const { ref, type } = column;
          if (type !== undefined) {
            return inMemoryField(column, ref, type);
          }
          // An opaque column keeps the source's own Arrow type on the
          // output. Its `nullable` mirrors the source: CH's outer join
          // fills unmatched `Array(...)` cells with the empty-list
          // default (not NULL, since `Nullable(Array(...))` is not a
          // valid type), so the output stays non-nullable.
          const fromLeft = index < leftColumns.length;
          const source = fromLeft ? leftColumns[index]! : rightColumns[index - leftColumns.length]!;
          return field(ref, source.type, false);
        }),
        metadata: new Map(),
      },
      operation.columns.map(({ type, unmatched }, index) => {
        const fromLeft = index < leftColumns.length;
        const column = fromLeft ? leftColumns[index]! : rightColumns[index - leftColumns.length]!;
        const rows = fromLeft ? positions.left : positions.right;
        if (type !== undefined) {
          const writer = inMemoryColumnWriter(type, length);
          for (let at = 0; at < length; at += 1) {
            const row = rows[at]!;
            writer.add(row < 0 ? unmatched : column.at(row));
          }
          return writer.finish();
        }
        const emptyCell = opaqueDefaultCell(column.type);
        // A visitor builds the column in one pass, without an array of its cells.
        return columnFromValues(
          (emit) => {
            for (let at = 0; at < length; at += 1) {
              const row = rows[at]!;
              emit(row < 0 ? emptyCell : column.at(row));
            }
          },
          column.type,
          { useBigInt: true },
        );
      }),
    ),
    undefined,
    columnMeta,
  );
}

/**
 * CH's outer-join fill for an opaque column, keyed on the source
 * column's Arrow type. Only `List` and `LargeList` are supported today
 * — other opaque Arrow types (decimal, map, struct) throw so a
 * divergence never lands silently; the planner should have already
 * refused those queries.
 */
function opaqueDefaultCell(type: { typeId: number }): unknown {
  if (type.typeId === Type.List || type.typeId === Type.LargeList) {
    return [];
  }
  throw new Error(
    `executeInMemoryJoin: no opaque-column default fill for Arrow type ${type.typeId}`,
  );
}

/**
 * The right rows of a join with equality keys, chained by key in row order.
 * {@link first} returns the first right row with the key of a left row, and
 * {@link next} holds the next right row with the same key, or -1.
 */
class JoinIndex {
  readonly next: Int32Array;
  readonly #keys: InMemoryKeyTrie;
  readonly #nullsEqual: readonly boolean[];
  /** The {@link inMemoryJoinKey} values of the key of the row being read. */
  readonly #cells: unknown[];

  constructor(
    operation: InMemoryJoin<number>,
    rightColumns: readonly Column<unknown>[],
    rightRows: number,
  ) {
    const width = operation.keys.length;
    this.#nullsEqual = operation.keys.map(({ nulls_equal }) => nulls_equal);
    this.#cells = new Array<unknown>(width);
    this.#keys = new InMemoryKeyTrie(width);
    this.next = allocateTableArray(Int32Array, rightRows);
    const columns = operation.keys.map(({ right }) => rightColumns[right]!);
    // Rows are added last to first, so each chain starts at its lowest row.
    for (let row = rightRows - 1; row >= 0; row -= 1) {
      if (this.#read(columns, row)) {
        const leaf = this.#keys.leaf(this.#cells, true);
        const last = this.#cells[width - 1];
        this.next[row] = leaf.get(last) ?? -1;
        leaf.set(last, row);
      }
    }
  }

  /** Returns the first right row whose key equals the key of a left row, or -1. */
  first(columns: readonly Column<unknown>[], row: number): number {
    if (!this.#read(columns, row)) {
      return -1;
    }
    return this.#keys.leaf(this.#cells, false)?.get(this.#cells[columns.length - 1]) ?? -1;
  }

  /** Reads the key cells of `row` as {@link inMemoryJoinKey} values and returns whether the key can match. */
  #read(columns: readonly Column<unknown>[], row: number): boolean {
    for (let index = 0; index < columns.length; index += 1) {
      const cell = inMemoryJoinKey(
        columns[index]!.at(row) as InMemoryScalar,
        this.#nullsEqual[index]!,
      );
      if (cell === undefined) {
        return false;
      }
      this.#cells[index] = cell;
    }
    return true;
  }
}

/** Stores each output row's left and right row indexes; -1 marks a NULL-extended side. */
class JoinPositions {
  left: Int32Array<ArrayBuffer>;
  right: Int32Array<ArrayBuffer>;
  length = 0;

  /** `capacity` is the expected number of output rows; the arrays grow past it. */
  constructor(capacity: number) {
    this.left = allocateTableArray(Int32Array, capacity);
    this.right = allocateTableArray(Int32Array, capacity);
  }

  add(left: number, right: number): void {
    if (this.length === this.left.length) {
      const capacity = Math.max(this.length * 2, 8);
      this.left = resizeTableArray(Int32Array, this.left, capacity);
      this.right = resizeTableArray(Int32Array, this.right, capacity);
    }
    this.left[this.length] = left;
    this.right[this.length] = right;
    this.length += 1;
  }
}
