import { CAN_DETACH, TableBufferScope } from './table_buffer_scope.ts';

/** A typed array over an ordinary `ArrayBuffer`. */
export type TableArray =
  | Int8Array<ArrayBuffer>
  | Uint8Array<ArrayBuffer>
  | Int16Array<ArrayBuffer>
  | Uint16Array<ArrayBuffer>
  | Int32Array<ArrayBuffer>
  | Uint32Array<ArrayBuffer>
  | Float32Array<ArrayBuffer>
  | Float64Array<ArrayBuffer>
  | BigInt64Array<ArrayBuffer>
  | BigUint64Array<ArrayBuffer>;

/** The constructor of a {@link TableArray} type. */
export interface TableArrayType<T extends TableArray> {
  readonly BYTES_PER_ELEMENT: number;
  new (length: number): T;
  new (buffer: ArrayBuffer, byteOffset: number, length: number): T;
}

/**
 * Returns a zero-filled array of `length` elements with its own buffer. An
 * open {@link TableBufferScope} detaches the buffer on close when supported.
 */
export function allocateTableArray<T extends TableArray>(
  Type: TableArrayType<T>,
  length: number,
): T {
  const array = new Type(length);
  TableBufferScope.open?.adopt(array.buffer);
  return array;
}

/**
 * Returns `array` resized to `length` elements, with its values kept and
 * zeros after them. `array` must come from {@link allocateTableArray} or
 * {@link resizeTableArray} and is not read afterwards. Where
 * `ArrayBuffer.prototype.transfer` exists, the array is resized with
 * `transfer`, which detaches the previous buffer.
 */
export function resizeTableArray<T extends TableArray>(
  Type: TableArrayType<T>,
  array: T,
  length: number,
): T {
  const bytes = length * Type.BYTES_PER_ELEMENT;
  if (CAN_DETACH) {
    const resized = new Type(array.buffer.transfer(bytes), 0, length);
    TableBufferScope.open?.adopt(resized.buffer);
    return resized;
  }
  if (bytes <= array.byteLength) {
    return new Type(array.buffer, array.byteOffset, length);
  }
  const grown = new Type(length);
  new Uint8Array(grown.buffer).set(
    new Uint8Array(array.buffer, array.byteOffset, array.byteLength),
  );
  return grown;
}
