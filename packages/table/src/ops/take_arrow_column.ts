import { Column as ArrowColumn, Type } from '@uwdata/flechette';
import type { Batch, DataType, OffsetArray, TypedArray } from '@uwdata/flechette';
import { arrowBatch } from '@noemata/table/arrow_batch.ts';
import { isSharedArrowBuffer } from '@noemata/table/arrow_transport_storage.ts';
import { TableBufferScope } from '@noemata/table/table_buffer_scope.ts';
import {
  allocateTableArray,
  type TableArray,
  type TableArrayType,
} from '@noemata/table/table_arrays.ts';

/**
 * Selects source rows by index, or by the range starting at `start` when
 * `indices` is `null`. A source row outside the column produces a null row.
 */
export interface RowSelection {
  readonly indices: ArrayLike<number> | null;
  readonly start: number;
  readonly length: number;
}

interface DictionaryBatch extends Batch<unknown> {
  readonly dictionary: ArrowColumn<unknown>;
}

/** A numeric view over a values buffer. */
type Words = Uint8Array | Uint16Array | Int32Array | Float32Array | Float64Array;

type ValuesConstructor = TableArrayType<TableArray>;

/** The keys of a dictionary batch, whose index type is at most 32 bits wide. */
type Keys = Exclude<TypedArray, BigInt64Array | BigUint64Array>;

const EMPTY_VALIDITY = new Uint8Array(0);

/** Strings longer than this many bytes are copied with `Uint8Array.set` instead of a byte loop. */
const BYTE_LOOP_LIMIT = 64;

/**
 * Gathers the selected rows from `column` into one batch with exact-size
 * buffers. Returns `null` for unsupported types: Null, Interval, LargeUtf8,
 * LargeBinary, view, list, map, struct, union, and run-end-encoded types;
 * dictionaries with 64-bit indices or without one dictionary shared by every
 * batch; and dictionaries whose values have an unsupported type.
 *
 * A dictionary column keeps the source dictionary when
 * {@link keepsDictionary} allows it. Otherwise the result gets a dictionary
 * of the selected entries in order of first use.
 */
export function takeArrowColumn(
  column: ArrowColumn<unknown>,
  type: DataType,
  selection: RowSelection,
): ArrowColumn<unknown> | null {
  if (!takesType(type)) {
    return null;
  }
  if (selection.length === 0) {
    return new ArrowColumn([], type);
  }
  const rows = new BatchRows(column.data);
  const validity = new ValidityBits(selection.length);
  switch (type.typeId) {
    case Type.Bool:
      return finish(type, validity, gatherBits(rows, selection, validity));
    case Type.Utf8:
    case Type.Binary:
      return gatherBinary(rows, type, selection, validity);
    case Type.Dictionary:
      return gatherDictionary(column, type, selection, validity);
    default: {
      const values = gatherFixed(
        rows,
        selection,
        fixedStride(type)!,
        valuesConstructor(type),
        validity,
      );
      return finish(type, validity, values);
    }
  }
}

/**
 * Returns rows `[start, end)` of `column` in one batch. A range within one
 * batch may view its value buffers and byte-aligned validity or Bool bitmap
 * when {@link canView} permits; other buffers are copied. Ranges that cannot
 * be viewed use {@link takeArrowColumn}. Requires
 * `0 <= start <= end <= column.length`.
 */
export function sliceArrowColumn(
  column: ArrowColumn<unknown>,
  type: DataType,
  start: number,
  end: number,
): ArrowColumn<unknown> | null {
  if (start < end && takesType(type)) {
    let begin = 0;
    for (const batch of column.data) {
      if (start >= begin && end <= begin + batch.length) {
        const view = viewBatch(batch, type, start - begin, end - begin);
        if (view !== null) {
          return new ArrowColumn([view], type);
        }
        break;
      }
      begin += batch.length;
    }
  }
  return takeArrowColumn(column, type, { indices: null, start, length: end - start });
}

/**
 * Whether a result may view `view`. An open {@link TableBufferScope} detaches
 * unshared buffers of tables built during its work, so while the scope is
 * open, results may view only shared memory and buffers the scope owns.
 */
function canView(view: TypedArray): boolean {
  const scope = TableBufferScope.open;
  return scope === null || isSharedArrowBuffer(view.buffer) || scope.owns(view.buffer);
}

/**
 * Whether a result of `length` rows keeps `dictionary`: the dictionary has at
 * most as many entries as the result has rows, and the result may view every
 * buffer of it ({@link canView}).
 */
function keepsDictionary(dictionary: ArrowColumn<unknown>, length: number): boolean {
  if (dictionary.length > length) {
    return false;
  }
  if (TableBufferScope.open === null) {
    return true;
  }
  for (const batch of dictionary.data) {
    if (
      batch.children !== undefined ||
      (batch.validity !== undefined && !canView(batch.validity)) ||
      (batch.values !== undefined && !canView(batch.values)) ||
      (batch.offsets !== undefined && !canView(batch.offsets))
    ) {
      return false;
    }
  }
  return true;
}

function takesType(type: DataType): boolean {
  switch (type.typeId) {
    case Type.Bool:
    case Type.Utf8:
    case Type.Binary:
      return true;
    case Type.Dictionary:
      return type.indices.bitWidth < 64 && takesType(type.dictionary);
    default:
      return fixedStride(type) !== null;
  }
}

/** Number of values-buffer elements per row, or `null` for other types. */
function fixedStride(type: DataType): number | null {
  switch (type.typeId) {
    case Type.Int:
    case Type.Float:
    case Type.Date:
    case Type.Timestamp:
    case Type.Time:
    case Type.Duration:
      return 1;
    case Type.Decimal:
      return type.bitWidth <= 64 ? 1 : type.bitWidth / 64;
    case Type.FixedSizeBinary:
      return type.stride;
    default:
      return null;
  }
}

function valuesConstructor(type: DataType): ValuesConstructor {
  return (type as { values?: ValuesConstructor }).values ?? Uint8Array;
}

/** A one-batch column of `type` with the null rows of `validity`. */
function finish(
  type: DataType,
  validity: ValidityBits,
  values: TypedArray,
  offsets?: OffsetArray,
  dictionary: ArrowColumn<unknown> | null = null,
): ArrowColumn<unknown> {
  const options = {
    type,
    length: validity.length,
    nullCount: validity.nullCount,
    validity: validity.finish(),
    values,
    offsets,
  };
  return new ArrowColumn([arrowBatch(options, dictionary)], type);
}

/**
 * Returns a numeric view of `values`: float arrays stay unchanged, and other
 * arrays use words of at most 4 bytes so gathering 64-bit integers avoids
 * creating a `bigint` per row.
 */
function words(values: TypedArray): Words {
  if (values instanceof Float64Array || values instanceof Float32Array) {
    return values;
  }
  const { buffer, byteOffset, byteLength, BYTES_PER_ELEMENT } = values;
  if (BYTES_PER_ELEMENT === 1) {
    return new Uint8Array(buffer, byteOffset, byteLength);
  }
  if (BYTES_PER_ELEMENT === 2) {
    return new Uint16Array(buffer, byteOffset, byteLength / 2);
  }
  return new Int32Array(buffer, byteOffset, byteLength / 4);
}

function readBit(bits: Uint8Array, index: number): boolean {
  return (bits[index >> 3]! & (1 << (index & 7))) !== 0;
}

/** Finds the batch and row position for a column row. */
class BatchRows {
  readonly #batches: readonly Batch<unknown>[];
  /** The column row after the last row of each batch. */
  readonly #ends: number[] = [];
  #begin = 0;
  #end = 0;
  /** The batch of the row that {@link seek} last found, and its position. */
  batch: Batch<unknown>;
  position = 0;

  constructor(batches: readonly Batch<unknown>[]) {
    this.#batches = batches;
    let end = 0;
    for (const batch of batches) {
      end += batch.length;
      this.#ends.push(end);
    }
    // A column without batches has no rows, so `seek` never reads `batch`.
    this.batch = batches[0]!;
    this.#end = batches[0]?.length ?? 0;
  }

  /**
   * The row of {@link batch} that holds column row `row`, after moving
   * {@link batch} to that batch; -1 when the row is outside the column.
   */
  seek(row: number): number {
    if (row >= this.#begin && row < this.#end) {
      return row - this.#begin;
    }
    const ends = this.#ends;
    if (!(row >= 0 && row < (ends.at(-1) ?? 0))) {
      return -1;
    }
    let low = 0;
    let high = ends.length - 1;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (ends[middle]! > row) {
        high = middle;
      } else {
        low = middle + 1;
      }
    }
    this.#begin = low === 0 ? 0 : ends[low - 1]!;
    this.#end = ends[low]!;
    this.batch = this.#batches[low]!;
    this.position = low;
    return row - this.#begin;
  }

  /**
   * The row of {@link batch} for output row `index` of `selection`, or -1
   * after marking the output row null in `validity` when the source row is
   * null or outside the column.
   */
  select(selection: RowSelection, index: number, validity: ValidityBits): number {
    const { indices } = selection;
    const row = this.seek(indices === null ? selection.start + index : indices[index]!);
    if (row < 0 || isNull(this.batch, row)) {
      validity.setNull(index);
      return -1;
    }
    return row;
  }
}

/** Whether `batch` marks `row` as null. */
function isNull(batch: Batch<unknown>, row: number): boolean {
  const validity = batch.validity;
  return batch.nullCount > 0 && validity != null && !readBit(validity, row);
}

/** Builds a validity bitmap, allocating it when the first null row is found. */
class ValidityBits {
  readonly length: number;
  #bits: Uint8Array | null = null;
  nullCount = 0;

  constructor(length: number) {
    this.length = length;
  }

  setNull(row: number): void {
    if (this.#bits === null) {
      this.#bits = allocateTableArray(Uint8Array, (this.length + 7) >> 3).fill(255);
    }
    this.#bits[row >> 3]! &= ~(1 << (row & 7));
    this.nullCount += 1;
  }

  isNull(row: number): boolean {
    return this.#bits !== null && !readBit(this.#bits, row);
  }

  /** The bitmap, with the bits after the last row cleared; empty without null rows. */
  finish(): Uint8Array {
    const bits = this.#bits;
    if (bits === null) {
      return EMPTY_VALIDITY;
    }
    if ((this.length & 7) !== 0) {
      bits[bits.length - 1]! &= (1 << (this.length & 7)) - 1;
    }
    return bits;
  }
}

function gatherFixed(
  rows: BatchRows,
  selection: RowSelection,
  stride: number,
  Values: ValuesConstructor,
  validity: ValidityBits,
): TypedArray {
  const length = selection.length;
  const values = allocateTableArray(Values, length * stride);
  const target = words(values);
  // Words per row: the stride in elements, scaled by how many words an element spans.
  const width = (stride * values.BYTES_PER_ELEMENT) / target.BYTES_PER_ELEMENT;
  // One word view per source batch, created when a row of the batch is first read.
  const sources: (Words | undefined)[] = [];
  for (let index = 0; index < length; index += 1) {
    const row = rows.select(selection, index, validity);
    if (row < 0) {
      continue;
    }
    const source = (sources[rows.position] ??= words(rows.batch.values as TypedArray));
    if (width === 1) {
      target[index] = source[row]!;
    } else {
      for (let word = 0; word < width; word += 1) {
        target[index * width + word] = source[row * width + word]!;
      }
    }
  }
  return values;
}

function gatherBits(rows: BatchRows, selection: RowSelection, validity: ValidityBits): Uint8Array {
  const length = selection.length;
  const values = allocateTableArray(Uint8Array, (length + 7) >> 3);
  for (let index = 0; index < length; index += 1) {
    const row = rows.select(selection, index, validity);
    if (row >= 0 && readBit(rows.batch.values as Uint8Array, row)) {
      values[index >> 3]! |= 1 << (index & 7);
    }
  }
  return values;
}

/** Gathers 32-bit offsets and bytes, sizing the byte buffer before copying. */
function gatherBinary(
  rows: BatchRows,
  type: DataType,
  selection: RowSelection,
  validity: ValidityBits,
): ArrowColumn<unknown> | null {
  const { indices, start, length } = selection;
  let size = 0;
  for (let index = 0; index < length; index += 1) {
    const row = rows.select(selection, index, validity);
    if (row >= 0) {
      const offsets = rows.batch.offsets as Int32Array;
      size += offsets[row + 1]! - offsets[row]!;
    }
  }
  if (size > 0x7fff_ffff) {
    return null;
  }
  const offsets = allocateTableArray(Int32Array, length + 1);
  const bytes = allocateTableArray(Uint8Array, size);
  let position = 0;
  for (let index = 0; index < length; index += 1) {
    if (!validity.isNull(index)) {
      const row = rows.seek(indices === null ? start + index : indices[index]!);
      const sourceOffsets = rows.batch.offsets as Int32Array;
      const source = rows.batch.values as Uint8Array;
      const from = sourceOffsets[row]!;
      const to = sourceOffsets[row + 1]!;
      if (to - from > BYTE_LOOP_LIMIT) {
        bytes.set(source.subarray(from, to), position);
        position += to - from;
      } else {
        for (let byte = from; byte < to; byte += 1) {
          bytes[position] = source[byte]!;
          position += 1;
        }
      }
    }
    offsets[index + 1] = position;
  }
  return finish(type, validity, bytes, offsets);
}

function gatherDictionary(
  column: ArrowColumn<unknown>,
  type: DataType & { typeId: typeof Type.Dictionary },
  selection: RowSelection,
  validity: ValidityBits,
): ArrowColumn<unknown> | null {
  const dictionary = sharedDictionary(column);
  if (dictionary === null) {
    return null;
  }
  const rows = new BatchRows(column.data);
  const keys = gatherFixed(rows, selection, 1, valuesConstructor(type.indices), validity);
  const kept = keepsDictionary(dictionary, selection.length)
    ? dictionary
    : compactDictionary(dictionary, type.dictionary, keys as Keys, validity);
  return kept === null ? null : finish(type, validity, keys, undefined, kept);
}

/** Returns the shared batch dictionary, or `null` when batches use different dictionaries. */
function sharedDictionary(column: ArrowColumn<unknown>): ArrowColumn<unknown> | null {
  const batches = column.data as readonly DictionaryBatch[];
  const dictionary = batches[0]?.dictionary;
  if (dictionary === undefined) {
    return null;
  }
  for (const batch of batches) {
    if (batch.dictionary !== dictionary) {
      return null;
    }
  }
  return dictionary;
}

/**
 * Rewrites `keys` to index the used dictionary entries in first-use order and
 * returns that dictionary. Returns `null` when the dictionary values cannot
 * be gathered.
 */
function compactDictionary(
  dictionary: ArrowColumn<unknown>,
  type: DataType,
  keys: Keys,
  validity: ValidityBits,
): ArrowColumn<unknown> | null {
  const remap = allocateTableArray(Int32Array, dictionary.length).fill(-1);
  const order = allocateTableArray(Int32Array, Math.min(keys.length, dictionary.length));
  let used = 0;
  for (let index = 0; index < keys.length; index += 1) {
    if (validity.isNull(index)) {
      continue;
    }
    const key = keys[index]!;
    let next = remap[key]!;
    if (next < 0) {
      next = used;
      remap[key] = used;
      order[used] = key;
      used += 1;
    }
    keys[index] = next;
  }
  // Without a valid row, the dictionary keeps one entry, because an Arrow
  // stream must carry a dictionary batch for a dictionary field.
  const indices = used === 0 ? [0] : order.subarray(0, used);
  return takeArrowColumn(dictionary, type, { indices, start: 0, length: indices.length });
}

/**
 * Rows `[start, end)` of `batch` as a batch that views its buffers where
 * {@link sliceArrowColumn} says so, or `null` when the values can't be viewed.
 */
function viewBatch(
  batch: Batch<unknown>,
  type: DataType,
  start: number,
  end: number,
): Batch<unknown> | null {
  const length = end - start;
  const nullCount = countNulls(batch, start, end);
  const validity = nullCount === 0 ? EMPTY_VALIDITY : viewBits(batch.validity!, start, length);
  let values: TypedArray;
  let offsets: Int32Array | undefined;
  let dictionary: ArrowColumn<unknown> | null = null;
  switch (type.typeId) {
    case Type.Bool:
      values = viewBits(batch.values as Uint8Array, start, length);
      break;
    case Type.Utf8:
    case Type.Binary: {
      const source = batch.values as Uint8Array;
      const sourceOffsets = batch.offsets as Int32Array;
      if (!canView(source)) {
        return null;
      }
      const first = sourceOffsets[start]!;
      if (first === 0 && canView(sourceOffsets)) {
        offsets = sourceOffsets.subarray(start, end + 1);
      } else {
        offsets = allocateTableArray(Int32Array, length + 1);
        for (let index = 1; index <= length; index += 1) {
          offsets[index] = sourceOffsets[start + index]! - first;
        }
      }
      values = source.subarray(first, sourceOffsets[end]);
      break;
    }
    case Type.Dictionary: {
      const keys = batch.values as TypedArray;
      dictionary = (batch as DictionaryBatch).dictionary;
      if (!canView(keys) || !keepsDictionary(dictionary, length)) {
        return null;
      }
      values = keys.subarray(start, end);
      break;
    }
    default: {
      const stride = fixedStride(type)!;
      const source = batch.values as TypedArray;
      if (!canView(source)) {
        return null;
      }
      values = source.subarray(start * stride, end * stride);
    }
  }
  return arrowBatch({ type, length, nullCount, validity, values, offsets }, dictionary);
}

function countNulls(batch: Batch<unknown>, start: number, end: number): number {
  if (batch.nullCount === 0 || batch.validity == null) {
    return 0;
  }
  if (start === 0 && end === batch.length) {
    return batch.nullCount;
  }
  let nulls = 0;
  for (let row = start; row < end; row += 1) {
    nulls += isNull(batch, row) ? 1 : 0;
  }
  return nulls;
}

/** Returns the bits `[start, start + length)` as a view when allowed, or as a copy. */
function viewBits(bits: Uint8Array, start: number, length: number): Uint8Array {
  if ((start & 7) === 0 && canView(bits)) {
    return bits.subarray(start >> 3, (start + length + 7) >> 3);
  }
  const copy = allocateTableArray(Uint8Array, (length + 7) >> 3);
  for (let index = 0; index < length; index += 1) {
    if (readBit(bits, start + index)) {
      copy[index >> 3]! |= 1 << (index & 7);
    }
  }
  return copy;
}
