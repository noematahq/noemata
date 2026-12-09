import type { DataType } from '@uwdata/flechette';
import {
  bool,
  dateMillisecond,
  float64,
  int32,
  int64,
  nullType,
  timestamp,
  TimeUnit,
  utf8,
} from '@uwdata/flechette';

/**
 * JSON-friendly column type specifier used by frame definitions (e.g.
 * `@expr/derive`'s `types` map). Mapped to a concrete Flechette
 * {@link DataType} via {@link toArrowType}.
 *
 * Keep this set small and Arrow-aligned; consumers that need a more
 * precise width can pass an Arrow `DataType` instead.
 */
export type ColumnTypeSpec =
  'number' | 'integer' | 'bigint' | 'string' | 'boolean' | 'date' | 'timestamp' | 'null';

export const COLUMN_TYPE_SPECS: readonly ColumnTypeSpec[] = [
  'number',
  'integer',
  'bigint',
  'string',
  'boolean',
  'date',
  'timestamp',
  'null',
];

/**
 * Resolve a {@link ColumnTypeSpec} or raw Flechette {@link DataType} to
 * a concrete Arrow type instance. Strings map to a canonical pick:
 * `'number'` → `Float64`, `'integer'` → `Int32`, `'string'` →
 * `Utf8`, `'date'` / `'timestamp'` → `Timestamp[MILLISECOND]`, etc.
 */
export function toArrowType(spec: ColumnTypeSpec | DataType): DataType {
  if (typeof spec !== 'string') {
    return spec;
  }
  switch (spec) {
    case 'number':
      return float64();
    case 'integer':
      return int32();
    case 'bigint':
      return int64();
    case 'string':
      return utf8();
    case 'boolean':
      return bool();
    case 'date':
      return dateMillisecond();
    case 'timestamp':
      return timestamp(TimeUnit.MILLISECOND);
    case 'null':
      return nullType();
  }
}
