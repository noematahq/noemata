import type { Column as ArrowColumn, DataType } from '@uwdata/flechette';
import { columnFromArray } from '@uwdata/flechette';
import { CodecDecodeError } from '@noemata/table/codec_errors.ts';
import { Scalar } from '@noemata/table/scalar.ts';
import {
  arrowColumnBuilderOptions,
  type ColumnCreateOptions,
} from '@noemata/table/table_create_options.ts';
import {
  codecAcceptedTypeIds,
  codecAcceptsType,
  encodeColumnValues,
  resolveCodecSpec,
  type ValueCodec,
} from '@noemata/table/value_codec.ts';
import { EMPTY_META, mergeMeta, type ColumnMeta } from '@noemata/table/value_meta.ts';

/** Sentinel marking an as-yet-undecoded slot in the decode cache. */
const NOT_DECODED = Symbol('not-decoded');

/**
 * A homogeneous, typed sequence of values. Abstracts a Flechette
 * Arrow column and carries presentation metadata alongside it.
 *
 * Element access via {@link Column.at} returns a {@link Scalar} so that
 * downstream meta (format, display, …) flows with the value. Use
 * {@link Column.raw} or {@link Column.toArray} when only the payload is
 * needed.
 *
 * When `meta.codec` names a {@link ValueCodec}, reads return the
 * *logical* (decoded) value: `decode` runs lazily per cell and is
 * cached, so repeated reads are cheap and return a stable instance. The
 * underlying Arrow column is never mutated — cross to its raw (physical)
 * form explicitly with {@link Column.toArrow} (IPC, Arrow-only
 * utilities, structural ops).
 */
export class Column<T = unknown> {
  #arrow: ArrowColumn<T>;
  readonly meta: ColumnMeta;

  /** Codec resolved from the `meta.codec` spec, or `undefined` when none. */
  readonly #codec: ValueCodec | undefined;

  /** The spec's own config (e.g. the `table` codec's sidecar), passed to every decode. */
  readonly #codecConfig: unknown;

  /**
   * Per-cell decode cache, allocated on the first decoded read. Sparse:
   * unfilled slots hold {@link NOT_DECODED}. Shared across every read
   * path so a cell decodes at most once and keeps a stable identity.
   */
  #decoded: unknown[] | undefined;

  /**
   * Memoized {@link Column.toArray} result for a codec-free column.
   * Codec columns memoize per cell in {@link Column.#decoded} instead,
   * and copy out of it on each call.
   */
  #values: ReturnType<ArrowColumn<T>['toArray']> | undefined;

  constructor(arrow: ArrowColumn<T>, meta: ColumnMeta = EMPTY_META) {
    this.#arrow = arrow;
    this.meta = meta;
    const resolved = meta.codec ? resolveCodecSpec(meta.codec) : undefined;
    this.#codec = resolved?.codec;
    this.#codecConfig = resolved?.config;
    if (this.#codec && !codecAcceptsType(this.#codec, arrow.type)) {
      // Guard mis-tags (e.g. a numeric column tagged `json`): the codec
      // only decodes its accepted physical types. Caught at the tag site
      // rather than as a confusing decode failure deep in a read.
      throw new Error(
        `Column codec "${this.#codec.name}" does not accept Arrow type id ${arrow.type.typeId} ` +
          `(accepts type ids: ${codecAcceptedTypeIds(this.#codec).join(', ')})`,
      );
    }
  }

  get type(): DataType {
    return this.#arrow.type;
  }

  get length(): number {
    return this.#arrow.length;
  }

  /**
   * Return the cell at `index` as a {@link Scalar}, carrying this
   * column's data type and metadata. The Scalar's `value` is the
   * logical (decoded) value when a codec is set; its `type` stays the
   * physical Arrow type.
   */
  at(index: number): Scalar<T> {
    return new Scalar<T>(this.#arrow.type, this.raw(index), this.meta);
  }

  /**
   * Return the value at `index` without the {@link Scalar} wrapper —
   * the logical (decoded) value when a codec is set, else the raw Arrow
   * primitive. Prefer this in hot paths.
   */
  raw(index: number): T | null {
    const codec = this.#codec;
    if (!codec) {
      return this.#arrow.at(index);
    }
    const cache = (this.#decoded ??= new Array<unknown>(this.#arrow.length).fill(NOT_DECODED));
    const cached = cache[index];
    if (cached !== NOT_DECODED) {
      return cached as T | null;
    }
    const physical = this.#arrow.at(index);
    let decoded: unknown;
    if (physical == null && !codec.decodesNull) {
      decoded = null;
    } else {
      try {
        decoded = codec.decode(physical, this.#arrow.type, this.#codecConfig);
      } catch (cause) {
        throw new CodecDecodeError({ codec: codec.name, index, physical, cause });
      }
    }
    cache[index] = decoded;
    return decoded as T | null;
  }

  /**
   * Materialize the column as a value array — logical values when a
   * codec is set (decoded once, cached), else the raw Arrow array
   * (zero-copy where possible).
   *
   * Memoized, and **the result must be treated as read-only**: a
   * codec-free column already hands back the underlying Arrow buffer
   * whenever the batch is direct, so callers could never safely mutate
   * it. Consumers routinely ask for the same column more than once —
   * Observable Plot reads it once per channel it feeds, and a series
   * column feeds two — and re-deriving it means decoding every cell
   * again.
   */
  toArray(): ReturnType<ArrowColumn<T>['toArray']> {
    const codec = this.#codec;
    if (!codec) {
      return (this.#values ??= this.#arrow.toArray());
    }
    const n = this.#arrow.length;
    this.#decoded ??= new Array<unknown>(n).fill(NOT_DECODED);
    for (let i = 0; i < n; i += 1) {
      this.raw(i);
    }
    // Return a copy: the cache is the authoritative per-cell store
    // shared with raw()/at()/the iterator, so callers must not be able
    // to mutate it. Element identity is preserved (shallow copy).
    return this.#decoded.slice() as ReturnType<ArrowColumn<T>['toArray']>;
  }

  [Symbol.iterator](): Iterator<T | null> {
    if (!this.#codec) {
      return this.#arrow[Symbol.iterator]();
    }
    return this.#decodedValues();
  }

  *#decodedValues(): Generator<T | null> {
    const n = this.#arrow.length;
    for (let i = 0; i < n; i += 1) {
      yield this.raw(i);
    }
  }

  withMeta(meta: Partial<ColumnMeta>): Column<T> {
    return new Column(this.#arrow, mergeMeta(this.meta, meta));
  }

  /**
   * Hand off the underlying Flechette Arrow column in its physical
   * (un-decoded) form. Use when an Arrow-aware consumer needs the raw
   * column (IPC, structural ops, building a new Arrow table).
   */
  toArrow(): ArrowColumn<T> {
    return this.#arrow;
  }

  /**
   * Build a {@link Column} from logical values. When `meta.codec` names
   * a {@link ValueCodec}, the values are encoded to the codec's physical
   * Arrow type (`type` is ignored); otherwise an Arrow column is built
   * with `type` (or inferred).
   */
  static fromArray<T>(
    values: readonly T[],
    type?: DataType,
    meta?: ColumnMeta,
    options: ColumnCreateOptions = {},
  ): Column<T> {
    if (meta?.codec) {
      const { codec, config } = resolveCodecSpec(meta.codec);
      if (!codec.encode) {
        throw new Error(
          `Column.fromArray: the "${codec.name}" codec has no encoded form — its columns ` +
            `are built structurally (nestTable), not from logical values`,
        );
      }
      const encoded = encodeColumnValues(codec, values, config);
      return new Column(
        columnFromArray(encoded, codec.canonicalPhysicalType, arrowColumnBuilderOptions(options)),
        meta,
      ) as Column<T>;
    }
    return new Column(
      columnFromArray(values as T[], type, arrowColumnBuilderOptions(options)),
      meta,
    );
  }
}
