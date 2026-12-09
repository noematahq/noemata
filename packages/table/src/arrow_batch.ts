import { batchType } from '@uwdata/flechette';
import type { Batch, Column, DataType, OffsetArray, TypedArray } from '@uwdata/flechette';
import { ARROW_READ_OPTIONS } from '@noemata/table/arrow_read_options.ts';

/** The type and buffers for one batch of a column without children. */
export interface ArrowBatchOptions {
  readonly type: DataType;
  readonly length: number;
  readonly nullCount: number;
  /** The validity bitmap; empty when `nullCount` is 0. */
  readonly validity: Uint8Array;
  readonly values: TypedArray;
  /** The value offsets of a variable-width type. */
  readonly offsets?: OffsetArray;
}

type BatchConstructor = new (
  options: ArrowBatchOptions,
) => Batch<unknown> & { setDictionary?(dictionary: Column<unknown>): Batch<unknown> };

/**
 * Creates a Flechette batch over `options` using {@link ARROW_READ_OPTIONS}.
 * Pass `dictionary` for a dictionary type. This helper does not support
 * batches with children, sizes, or type IDs.
 */
export function arrowBatch(
  options: ArrowBatchOptions,
  dictionary: Column<unknown> | null,
): Batch<unknown> {
  const Constructor: BatchConstructor = batchType(options.type, ARROW_READ_OPTIONS);
  const batch = new Constructor(options);
  return dictionary === null ? batch : batch.setDictionary!(dictionary);
}
