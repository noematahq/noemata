import type { DataType } from '@uwdata/flechette';
import { bool, float64, nullType, utf8 } from '@uwdata/flechette';
import type { NullablePrimitive } from '@noemata/std-types/primitive.ts';
import { isNullablePrimitive } from '@noemata/std-types/primitive.ts';
import { EMPTY_META, mergeMeta, type ColumnMeta } from '@noemata/table/value_meta.ts';

/**
 * The raw JS payload of a {@link Scalar}, when narrowed to a primitive.
 * Surface this where consumers want a plain primitive rather than a
 * {@link Scalar} envelope (e.g. an element's serialized leaf value).
 */
export type ScalarValue = Exclude<NullablePrimitive, undefined>;

/**
 * A single typed value with optional presentation metadata.
 *
 * `type` is the Arrow {@link DataType} of the underlying value, including
 * for `null`s (a `null`-typed Scalar is distinct from a `Number`-typed
 * Scalar whose value happens to be `null`).
 */
export class Scalar<T = unknown> {
  readonly type: DataType;
  readonly value: T | null;
  readonly meta: ColumnMeta;

  constructor(type: DataType, value: T | null, meta: ColumnMeta = EMPTY_META) {
    this.type = type;
    this.value = value;
    this.meta = meta;
  }

  withMeta(meta: Partial<ColumnMeta>): Scalar<T> {
    return new Scalar(this.type, this.value, mergeMeta(this.meta, meta));
  }

  /**
   * Infer an Arrow {@link DataType} from a JS primitive and return a Scalar
   * wrapping it. Numbers infer to `Float64`, strings to `Utf8`, booleans to
   * `Bool`, and `null`/`undefined` to the Arrow `Null` type.
   *
   * For non-primitive values (e.g. an Arrow row object, a Date, a bigint),
   * the caller must construct the Scalar explicitly with a known type.
   */
  static fromPrimitive(value: NullablePrimitive, meta?: ColumnMeta): Scalar {
    if (value === null || value === undefined) {
      return new Scalar(nullType(), null, meta);
    }
    if (typeof value === 'number') {
      return new Scalar(float64(), value, meta);
    }
    if (typeof value === 'string') {
      return new Scalar(utf8(), value, meta);
    }
    if (typeof value === 'boolean') {
      return new Scalar(bool(), value, meta);
    }
    throw new Error(`Scalar.fromPrimitive: unsupported value type ${typeof value}`);
  }

  static isPrimitiveValue(value: unknown): value is NullablePrimitive {
    return isNullablePrimitive(value);
  }
}
