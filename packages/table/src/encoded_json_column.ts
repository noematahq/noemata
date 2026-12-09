import { batchType, Column as ArrowColumn, utf8 } from '@uwdata/flechette';
import type { ColumnBuilderOptions, Batch } from '@uwdata/flechette';
import { EncodedJson } from '@noemata/table/encoded_json.ts';

/**
 * Builds a `Utf8` column from the bytes of `values`, or returns `null` when a
 * value is neither `null`, `undefined`, nor an {@link EncodedJson}, or when
 * `options` limits the batch size. The column has the batches and buffer
 * lengths that `columnFromArray` gives it for the texts.
 */
export function encodedJsonColumn(
  values: readonly unknown[],
  options: ColumnBuilderOptions,
): ArrowColumn<string> | null {
  if (options.maxBatchRows !== undefined) {
    return null;
  }
  let size = 0;
  let nullCount = 0;
  for (const value of values) {
    if (value == null) {
      nullCount += 1;
    } else if (EncodedJson.is(value)) {
      size += value.bytes.length;
    } else {
      return null;
    }
  }
  const type = utf8();
  const length = values.length;
  if (length === 0) {
    return new ArrowColumn<string>([], type);
  }
  const offsets = new Int32Array(align64(length + 1, 4));
  const bytes = new Uint8Array(align64(size + 1, 1));
  const validity = new Uint8Array(nullCount === 0 ? 0 : align64((length >> 3) + 1, 1));
  let position = 0;
  for (let index = 0; index < length; index++) {
    const value = values[index];
    if (value instanceof EncodedJson) {
      bytes.set(value.bytes, position);
      position += value.bytes.length;
      if (nullCount > 0) {
        validity[index >> 3]! |= 1 << (index % 8);
      }
    }
    offsets[index + 1] = position;
  }
  const Utf8Batch = batchType(type, options);
  return new ArrowColumn([
    new Utf8Batch({ length, nullCount, type, validity, values: bytes, offsets }) as Batch<string>,
  ]);
}

/** Rounds a buffer of `length` elements of `bytesPerElement` bytes up to a multiple of 64 bits. */
function align64(length: number, bytesPerElement: number): number {
  const bytes = length * bytesPerElement;
  return (Math.ceil(bytes / 8) * 8) / bytesPerElement;
}
