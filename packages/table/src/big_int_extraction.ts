import { batchType, columnFromArray, Type } from '@uwdata/flechette';
import type { Column as ArrowColumn, DataType, Field, TypedArray } from '@uwdata/flechette';

/** Build typed values with standard bigint extraction for every nested Int64 type. */
export function columnFromArrayWithBigIntExtraction<T>(
  values: T[] | TypedArray,
  type: DataType,
): ArrowColumn<T> {
  return columnFromArray(values, type, { useBigInt: typeCanExtractBigInt(type) });
}

function typeCanExtractBigInt(type: DataType): boolean {
  if (batchType(type) !== batchType(type, { useBigInt: true })) {
    return true;
  }
  if (type.typeId === Type.Dictionary && typeCanExtractBigInt(type.dictionary)) {
    return true;
  }
  const children = (type as DataType & { readonly children?: readonly Field[] }).children;
  return children?.some((child) => typeCanExtractBigInt(child.type)) ?? false;
}
