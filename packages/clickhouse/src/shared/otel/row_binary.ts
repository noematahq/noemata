import { BinaryBuffer, writeString, writeVarUInt } from './binary.ts';

/**
 * One column in a `RowBinaryWithNamesAndTypes` stream. `type` is the
 * ClickHouse type string used in the header (e.g. `"DateTime64(9)"`).
 * `write` appends one row's value at the current buffer position.
 *
 * For input we deliberately use simple types (`String`,
 * `Map(String, String)`, etc.) rather than `LowCardinality(String)` —
 * ClickHouse coerces compatible types at the boundary
 * (`allow_types_conversion=1`, on by default), so we avoid the cost of
 * implementing the LowCardinality wire encoding.
 */
export interface Column<T> {
  name: string;
  type: string;
  write: (buf: BinaryBuffer, row: T) => void;
}

/**
 * Header for `RowBinaryWithNamesAndTypes`: varuint(N), then N column
 * names, then N column types.
 */
function writeRowBinaryHeader<T>(buf: BinaryBuffer, columns: readonly Column<T>[]): void {
  writeVarUInt(buf, columns.length);
  for (const column of columns) {
    writeString(buf, column.name);
  }
  for (const column of columns) {
    writeString(buf, column.type);
  }
}

/** Append each row's columns in order. No leading row count. */
function writeRows<T>(buf: BinaryBuffer, columns: readonly Column<T>[], rows: Iterable<T>): void {
  for (const row of rows) {
    for (const column of columns) {
      column.write(buf, row);
    }
  }
}

/**
 * Build the full `RowBinaryWithNamesAndTypes` payload (header + rows)
 * for a batch.
 */
export function encodeBatch<T>(columns: readonly Column<T>[], rows: Iterable<T>): Uint8Array {
  const buf = new BinaryBuffer();
  writeRowBinaryHeader(buf, columns);
  writeRows(buf, columns, rows);
  return buf.toUint8Array();
}
