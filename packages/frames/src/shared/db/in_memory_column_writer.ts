import { columnFromArray, type Column as ArrowColumn, type DataType } from '@uwdata/flechette';
import type { InMemoryValueType } from '@noemata/sql/plan/in_memory_type.ts';
import { ARROW_READ_OPTIONS } from '@noemata/table/arrow_read_options.ts';
import { TableBufferScope } from '@noemata/table/table_buffer_scope.ts';
import { inMemoryArrowType } from './in_memory_arrow_type.ts';
import { InMemoryColumnWriterError } from './in_memory_column_writer_errors.ts';
import { sizedColumnWriter } from './in_memory_sized_column_writer.ts';

/**
 * Builds an Arrow column from the cells of one planned column in row order.
 * The values, Arrow type, batch class, null count, and typed array lengths
 * match `columnFromArray(cells, inMemoryArrowType(type), { useBigInt: true })`.
 * The `ArrayBuffer` behind a typed array can be shorter.
 */
export interface InMemoryColumnWriter {
  add(value: unknown): void;
  finish(): ArrowColumn<unknown>;
}

/**
 * Creates a writer for `rows` cells of `type`. Inside a `TableBufferScope`,
 * integer, float, timestamp, boolean, and UTF-8 cells go into buffers sized
 * for `rows` cells (`sizedColumnWriter`); other writers keep the cells until
 * they build the column. Empty columns with the same Arrow type share one
 * column object.
 */
export function inMemoryColumnWriter(type: InMemoryValueType, rows: number): InMemoryColumnWriter {
  const arrow = inMemoryArrowType(type);
  if (rows === 0) {
    return new EmptyWriter(arrow);
  }
  // Tasks detach these buffers when the scope closes; sized buffers raised peak RSS on the main thread (PR #2832).
  const sized = TableBufferScope.open === null ? null : sizedColumnWriter(arrow, rows);
  return sized ?? new CellWriter(arrow);
}

const EMPTY_COLUMNS = new WeakMap<DataType, ArrowColumn<unknown>>();

/** Returns one shared empty column for each Arrow type. */
class EmptyWriter implements InMemoryColumnWriter {
  readonly #type: DataType;

  constructor(type: DataType) {
    this.#type = type;
  }

  add(): void {
    throw new InMemoryColumnWriterError(
      'An in-memory column writer for zero rows received a cell.',
    );
  }

  finish(): ArrowColumn<unknown> {
    let column = EMPTY_COLUMNS.get(this.#type);
    if (column === undefined) {
      column = columnFromArray([], this.#type, ARROW_READ_OPTIONS);
      EMPTY_COLUMNS.set(this.#type, column);
    }
    return column;
  }
}

/** Keeps the cells and builds the column with `columnFromArray`. */
class CellWriter implements InMemoryColumnWriter {
  readonly #type: DataType;
  readonly #cells: unknown[] = [];

  constructor(type: DataType) {
    this.#type = type;
  }

  add(value: unknown): void {
    this.#cells.push(value);
  }

  finish(): ArrowColumn<unknown> {
    return columnFromArray(this.#cells, this.#type, ARROW_READ_OPTIONS);
  }
}
