import type { DataType } from '@uwdata/flechette';
import { bool, dateMillisecond, float64, int64, nullType, utf8 } from '@uwdata/flechette';

/**
 * The dynamic type — a value whose type is known only at runtime and
 * may be structured (an object or array). Produced by `json()`, by
 * member/index access, by `map`/`list` literals, and by codec-decoded
 * columns.
 *
 * `DYN` is deliberately distinct from the Arrow `Null` type: both lower
 * to runtime inference at the column boundary, but `Null` means "the
 * null type" while `DYN` means "dynamic". Keeping them apart lets static
 * code tell a structured/dynamic value from a genuine null — e.g. so a
 * `json` column reads as dynamic rather than as its physical `Utf8`.
 */
export const DYN: unique symbol = Symbol('cel.dyn');
export type Dyn = typeof DYN;

/**
 * A CEL value's statically-resolved type: a concrete Arrow
 * {@link DataType}, or {@link DYN}. (The Arrow `Null` type still appears
 * as the "no static type — infer at runtime" case for non-dynamic
 * expressions.)
 */
export type CELType = DataType | Dyn;

/** Whether `type` is the dynamic type. */
export function isDyn(type: CELType): type is Dyn {
  return type === DYN;
}

/**
 * Lower a {@link CELType} to a concrete Arrow {@link DataType} for the
 * column-build boundary. {@link DYN} becomes the Arrow `Null` sentinel,
 * which the row evaluator reads as "infer the type from runtime values"
 * — so a dynamic result behaves exactly as it does today until the
 * boundary learns to encode structured values (Phase 2).
 */
export function celTypeToArrow(type: CELType): DataType {
  return isDyn(type) ? nullType() : type;
}

/**
 * Infer a {@link CELType} from a JS value. Used to register context
 * variables with a meaningful type (rather than leaving them at `dyn` /
 * Null). Objects and arrays infer to {@link DYN}; `null`/`undefined`
 * fall back to `nullType()`, at which point the variable behaves
 * opaquely under the validator.
 */
export function inferTypeFromValue(value: unknown): CELType {
  if (value === null || value === undefined) return nullType();
  if (typeof value === 'number') return float64();
  if (typeof value === 'bigint') return int64();
  if (typeof value === 'string') return utf8();
  if (typeof value === 'boolean') return bool();
  if (value instanceof Date) return dateMillisecond();
  if (typeof value === 'object') return DYN;
  return nullType();
}
