import { Column as ArrowColumn, Precision, TimeUnit, Type, type DataType } from '@uwdata/flechette';
import { arrowBatch } from '@noemata/table/arrow_batch.ts';
import {
  allocateTableArray,
  resizeTableArray,
  type TableArray,
} from '@noemata/table/table_arrays.ts';
import type { InMemoryColumnWriter } from './in_memory_column_writer.ts';
import { InMemoryColumnWriterError } from './in_memory_column_writer_errors.ts';

/** The validity of a batch without nulls, as Flechette's builders give it. */
const NO_NULLS = new Uint8Array(0);

/** Bytes reserved per string cell before a UTF-8 writer grows its byte buffer. */
const STRING_BYTES_PER_ROW = 16;

/** ASCII strings up to this length are copied one code unit at a time; longer strings use `TextEncoder`. */
const SHORT_STRING = 32;

const encoder = new TextEncoder();

type BigIntArray = BigInt64Array<ArrayBuffer> | BigUint64Array<ArrayBuffer>;

type NumberArray = Exclude<TableArray, BigIntArray>;

/** `bytes` rounded up to a multiple of 8, the byte length Flechette's builders give a buffer. */
function padded(bytes: number): number {
  return (bytes + 7) & ~7;
}

/** The element count of a `bytesPerElement` array of `rows` elements padded to a multiple of 8 bytes. */
function paddedElements(rows: number, bytesPerElement: number): number {
  return padded(rows * bytesPerElement) / bytesPerElement;
}

/** The padded byte length of a bitmap of `rows` bits. */
function bitmapBytes(rows: number): number {
  return padded(((rows - 1) >> 3) + 1);
}

/** Sets bit `index` of `bits`. */
function setBit(bits: Uint8Array, index: number): void {
  bits[index >> 3]! |= 1 << (index & 7);
}

/**
 * Returns a writer that stores `rows` cells of `type` in buffers allocated
 * for that row count, or `null` for a type without one: Float16, timestamps
 * in a unit other than milliseconds, lists, and the null type.
 */
export function sizedColumnWriter(type: DataType, rows: number): InMemoryColumnWriter | null {
  switch (type.typeId) {
    case Type.Int: {
      const values = allocateTableArray<TableArray>(
        type.values,
        paddedElements(rows, type.values.BYTES_PER_ELEMENT),
      );
      return values instanceof BigInt64Array || values instanceof BigUint64Array
        ? new BigIntWriter(type, rows, values)
        : new NumberWriter(type, rows, values);
    }
    case Type.Float: {
      if (type.precision === Precision.HALF) {
        return null;
      }
      return new NumberWriter(
        type,
        rows,
        allocateTableArray<NumberArray>(
          type.values,
          paddedElements(rows, type.values.BYTES_PER_ELEMENT),
        ),
      );
    }
    case Type.Timestamp: {
      // Flechette's builder converts milliseconds with `BigInt(value)` and scales other units.
      if (type.unit !== TimeUnit.MILLISECOND) {
        return null;
      }
      return new BigIntWriter(
        type,
        rows,
        allocateTableArray(BigInt64Array, paddedElements(rows, 8)),
      );
    }
    case Type.Bool:
      return new BoolWriter(type, rows);
    case Type.Utf8:
      return new Utf8Writer(type, rows);
    default:
      return null;
  }
}

/**
 * Writes exactly `rows` cells in row order and builds one batch, as
 * `columnFromArray` does. The validity bitmap is allocated at the first null
 * cell.
 */
abstract class SizedWriter implements InMemoryColumnWriter {
  readonly #type: DataType;
  readonly #rows: number;
  #validity: Uint8Array | null = null;
  #nullCount = 0;
  #row = 0;

  constructor(type: DataType, rows: number) {
    this.#type = type;
    this.#rows = rows;
  }

  add(value: unknown): void {
    const row = this.#row;
    if (row === this.#rows) {
      throw new InMemoryColumnWriterError(
        `An in-memory column writer for ${this.#rows} rows received another cell.`,
      );
    }
    this.#row = row + 1;
    if (value != null) {
      if (this.#validity !== null) {
        setBit(this.#validity, row);
      }
      this.store(row, value);
      return;
    }
    if (this.#validity === null) {
      // Every earlier cell holds a value.
      const bits = allocateTableArray(Uint8Array, bitmapBytes(this.#rows));
      bits.fill(0xff, 0, row >> 3);
      bits[row >> 3] = (1 << (row & 7)) - 1;
      this.#validity = bits;
    }
    this.#nullCount += 1;
    this.storeNull(row);
  }

  finish(): ArrowColumn<unknown> {
    if (this.#row !== this.#rows) {
      throw new InMemoryColumnWriterError(
        `An in-memory column writer for ${this.#rows} rows received ${this.#row} cells.`,
      );
    }
    return new ArrowColumn([
      arrowBatch(
        {
          type: this.#type,
          length: this.#rows,
          nullCount: this.#nullCount,
          validity: this.#validity ?? NO_NULLS,
          values: this.values(),
          offsets: this.offsets(),
        },
        null,
      ),
    ]);
  }

  /** Stores the non-null cell at `row`. */
  protected abstract store(row: number, value: unknown): void;

  /** Stores the null cell at `row`, whose validity bit stays unset. */
  protected storeNull(_row: number): void {}

  protected abstract values(): NumberArray | BigIntArray;

  protected offsets(): Int32Array | undefined {
    return undefined;
  }
}

/** Integers of up to 32 bits and floats, assigned to the typed array as Flechette's builder does. */
class NumberWriter extends SizedWriter {
  readonly #values: NumberArray;

  constructor(type: DataType, rows: number, values: NumberArray) {
    super(type, rows);
    this.#values = values;
  }

  protected store(row: number, value: unknown): void {
    this.#values[row] = value as number;
  }

  protected values(): NumberArray {
    return this.#values;
  }
}

/** 64-bit integers and millisecond timestamps, converted with `BigInt` as Flechette's builders do. */
class BigIntWriter extends SizedWriter {
  readonly #values: BigIntArray;

  constructor(type: DataType, rows: number, values: BigIntArray) {
    super(type, rows);
    this.#values = values;
  }

  protected store(row: number, value: unknown): void {
    this.#values[row] = BigInt(value as bigint | number);
  }

  protected values(): BigIntArray {
    return this.#values;
  }
}

/** Booleans, as a bitmap with a bit set for each truthy cell. */
class BoolWriter extends SizedWriter {
  readonly #values: Uint8Array<ArrayBuffer>;

  constructor(type: DataType, rows: number) {
    super(type, rows);
    this.#values = allocateTableArray(Uint8Array, bitmapBytes(rows));
  }

  protected store(row: number, value: unknown): void {
    if (value) {
      setBit(this.#values, row);
    }
  }

  protected values(): Uint8Array<ArrayBuffer> {
    return this.#values;
  }
}

/**
 * UTF-8 strings, encoded at `add` into one byte buffer with an offset per
 * cell. The buffer starts at `STRING_BYTES_PER_ROW` bytes per row and doubles
 * when a string does not fit; `finish` trims it to the padded written length.
 * Growing and trimming use `resizeTableArray`.
 */
class Utf8Writer extends SizedWriter {
  readonly #offsets: Int32Array;
  #bytes: Uint8Array<ArrayBuffer>;
  #position = 0;

  constructor(type: DataType, rows: number) {
    super(type, rows);
    this.#offsets = allocateTableArray(Int32Array, paddedElements(rows + 1, 4));
    this.#bytes = allocateTableArray(Uint8Array, padded(rows * STRING_BYTES_PER_ROW));
  }

  protected store(row: number, value: unknown): void {
    this.#write(value as string);
    this.#offsets[row + 1] = this.#position;
  }

  protected override storeNull(row: number): void {
    this.#offsets[row + 1] = this.#position;
  }

  protected values(): Uint8Array<ArrayBuffer> {
    // Builders pad the bytes after the last string, even when it ends on a multiple of 8.
    const length = padded(this.#position + 1);
    if (this.#bytes.length !== length) {
      this.#bytes = resizeTableArray(Uint8Array, this.#bytes, length);
    }
    return this.#bytes;
  }

  protected override offsets(): Int32Array {
    return this.#offsets;
  }

  /** Appends the UTF-8 bytes of `text`. */
  #write(text: string): void {
    // Each UTF-16 code unit takes at least one byte.
    this.#reserve(text.length);
    const start = this.#position;
    if (text.length <= SHORT_STRING) {
      const bytes = this.#bytes;
      let position = start;
      for (let index = 0; index < text.length; index += 1) {
        const code = text.charCodeAt(index);
        if (code >= 0x80) {
          this.#encode(text, start);
          return;
        }
        bytes[position] = code;
        position += 1;
      }
      this.#position = position;
      return;
    }
    this.#encode(text, start);
  }

  /** Encodes `text` at `start`, which has room for `text.length` bytes. */
  #encode(text: string, start: number): void {
    const { read, written } = encoder.encodeInto(text, this.#bytes.subarray(start));
    this.#position = start + written;
    if (read < text.length) {
      // `encodeInto` stops before a character that does not fit, and a UTF-16
      // code unit takes at most three bytes.
      this.#reserve((text.length - read) * 3);
      this.#position += encoder.encodeInto(
        text.substring(read),
        this.#bytes.subarray(this.#position),
      ).written;
    }
  }

  /** Grows the byte buffer so that `bytes` more bytes fit after the written position. */
  #reserve(bytes: number): void {
    const needed = this.#position + bytes;
    if (needed <= this.#bytes.length) {
      return;
    }
    let capacity = Math.max(this.#bytes.length * 2, 8);
    while (capacity < needed) {
      capacity *= 2;
    }
    this.#bytes = resizeTableArray(Uint8Array, this.#bytes, capacity);
  }
}
