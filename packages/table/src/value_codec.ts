import type { DataType } from '@uwdata/flechette';
import { largeList, largeUtf8, list, struct, Type, utf8, utf8View } from '@uwdata/flechette';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import { CodecEncodeError } from '@noemata/table/codec_errors.ts';
import { nestedCellTable } from '@noemata/table/ops/nest.ts';
import { listElementType } from '@noemata/table/ops/unnest.ts';
import type { NestedTableMeta } from '@noemata/table/value_meta.ts';
import { EncodedJson } from '@noemata/table/encoded_json.ts';

/**
 * The `ColumnMeta.codec` value — self-contained: a bare name for a
 * parameterless codec, or an external variant `{ <name>: <config> }` for a
 * parametric one. The `table` codec always carries its
 * {@link NestedTableMeta} (the source table's meta plus the nested fields'
 * column meta), so the tag and its parameters cannot drift apart.
 */
export type ColumnCodecSpec = 'json' | { table: NestedTableMeta };

/** A {@link ColumnCodecSpec} resolved to its registered codec plus its own config. */
export interface ResolvedColumnCodec {
  codec: ValueCodec;
  /** The spec's config (e.g. the `table` codec's {@link NestedTableMeta}); `undefined` for a bare name. */
  config: unknown;
}

/** Resolve a {@link ColumnCodecSpec} to its codec + config; throws on an unknown name. */
export function resolveCodecSpec(spec: ColumnCodecSpec): ResolvedColumnCodec {
  if (typeof spec === 'string') {
    return { codec: resolveValueCodec(spec), config: undefined };
  }
  const { type, value } = fromExternalVariant(spec);
  return { codec: resolveValueCodec(type), config: value };
}

/** The codec name a {@link ColumnCodecSpec} tags, without resolving it. */
export function codecSpecName(spec: ColumnCodecSpec): string {
  return typeof spec === 'string' ? spec : fromExternalVariant(spec).type;
}

/**
 * A bidirectional transform between a column's *physical* representation
 * (what Flechette/Arrow stores, what IPC encodes, what the database
 * sees) and its *logical* representation (what Noemata consumers read).
 *
 * Engaged only at the Noemata value boundary ({@link Column} /
 * {@link Table}), never inside Flechette: `decode` runs lazily on read
 * and is cached per cell; `encode` runs eagerly when a column is built
 * from logical values. The physical Arrow buffers stay the source of
 * truth and are never mutated, so `toArrow()` / IPC always observe the
 * canonical physical form.
 *
 * A column carries its codec as a {@link ColumnCodecSpec} in
 * `ColumnMeta.codec`; a column with no codec is read/written verbatim
 * (identity).
 */
export interface ValueCodec<Logical = unknown, Physical = unknown> {
  /** Registry name; what a {@link ColumnCodecSpec} tags. */
  readonly name: string;
  /**
   * Canonical Arrow type produced by {@link ValueCodec.encode} — the
   * type a fresh codec column is built with. Must itself be one of
   * {@link ValueCodec.physicalTypes} so an encoded column passes its
   * own guard.
   */
  readonly canonicalPhysicalType: DataType;
  /**
   * Physical Arrow types {@link ValueCodec.decode} accepts on read. A
   * column or scalar is accepted when its type — or, for a
   * dictionary-encoded column, its *value* type — matches one of these
   * by type id. List every interchangeable representation: the `json`
   * codec reads any Arrow string (`Utf8` / `LargeUtf8` / `Utf8View`),
   * including a dictionary-encoded one (a `LowCardinality(String)`),
   * since each materializes to a JS string for `JSON.parse`.
   */
  readonly physicalTypes: readonly DataType[];
  /**
   * physical (stored) → logical (materialized). Throws on malformed input.
   * Receives the column's physical Arrow `type` alongside the cell, so a
   * parametric codec (e.g. `table`, whose logical shape follows the
   * column's own list-element fields) can decode without a canonical type;
   * value-only codecs (e.g. `json`) ignore it. `config` is the codec's own
   * parameter from the {@link ColumnCodecSpec} (the `table` codec's
   * {@link NestedTableMeta} sidecar); absent for a bare-name spec or when a
   * caller decodes a bare value outside any column.
   */
  decode(physical: Physical, type: DataType, config?: unknown): Logical;
  /**
   * logical → physical (stored). Absent when the logical form has no
   * physical encoding — the `table` codec's cells are built structurally
   * by `nestTable` (the physical struct schema is per-column, which no
   * single canonical type can express). A codec without `encode` is
   * *opaque to value-rewriting ops*: `map`/`derive` fn entries, rollup
   * re-encoding, `Column.fromArray`, and CEL bindings must refuse such
   * columns with a clear error, and consumers unpack them via
   * `unnestTable` instead.
   */
  encode?(logical: Logical, config?: unknown): Physical;
  /**
   * Physical-type refinement for parametric codecs. When present, it
   * replaces the {@link ValueCodec.physicalTypes} type-id match in
   * {@link codecAcceptsType} — the `table` codec accepts any list whose
   * *element* is a struct (including `FixedSizeList`), and rejects e.g.
   * a `List<Utf8>` up front rather than as a per-cell decode failure.
   */
  acceptsType?(type: DataType): boolean;
  /**
   * When `true`, physical nulls are routed through {@link ValueCodec.decode}
   * instead of short-circuiting to logical `null` — for codecs whose logical
   * domain has a value for "absent" (a nested table decodes null to a
   * zero-row table, so consumers never branch). Default: nulls stay `null`.
   */
  readonly decodesNull?: boolean;
}

/**
 * Parse/serialize JSON text. Encodes to `Utf8`, writing the text of an
 * {@link EncodedJson} as it is; decodes any Arrow string representation
 * (plain or dictionary-encoded). Decodes an empty string to `null` because
 * ClickHouse uses `''` as the default for unmatched non-nullable `String`
 * cells in outer joins.
 */
const JSON_CODEC: ValueCodec = {
  name: 'json',
  canonicalPhysicalType: utf8(),
  physicalTypes: [utf8(), largeUtf8(), utf8View()],
  decode: (physical) => (physical === '' ? null : JSON.parse(physical as string)),
  encode: (logical) => (EncodedJson.is(logical) ? logical.text : JSON.stringify(logical)),
};

/**
 * Nested sub-table column (see `nestTable`): physically a list of structs,
 * logically a {@link import("./table.ts").Table} per cell, typed by the
 * column's own element fields and restored from the spec's
 * {@link NestedTableMeta} config. `decodesNull` — an absent group (e.g. an
 * unmatched left join) reads as a zero-row table with the same columns.
 * No `encode`: the physical type is parametric (per-column struct fields),
 * so nested columns are constructed structurally by `nestTable` and are
 * opaque to value-rewriting ops — unpack with `unnestTable`.
 *
 * TODO(nested-codec): a codec without `encode` is a half-codec — decide
 * whether this belongs here at all. Either make `encode` total (a logical
 * `Table` carries its own Arrow schema, so `encode` could emit struct rows
 * if the construction paths derived the physical type from the data/config
 * instead of the static `canonicalPhysicalType` — that is the actual
 * blocker), or accept that a nested column is not a value *encoding* but a
 * structural column kind, and move it to a first-class home (likely
 * alongside densify's TODO(metadata) `Table` metadata slot). Whichever way,
 * the opacity guards in derive/map/rollup/densify/CEL key off the missing
 * `encode` and would follow the representation.
 */
const TABLE_CODEC: ValueCodec = {
  name: 'table',
  canonicalPhysicalType: list(struct([])),
  physicalTypes: [list(struct([])), largeList(struct([]))],
  decodesNull: true,
  // The config is this codec's own spec parameter, typed by `ColumnCodecSpec`.
  decode: (physical, type, config) =>
    nestedCellTable(type, physical, config as NestedTableMeta | undefined),
  acceptsType: (type) => listElementType(type)?.typeId === Type.Struct,
};

const CODECS: ReadonlyMap<string, ValueCodec> = new Map<string, ValueCodec>([
  [JSON_CODEC.name, JSON_CODEC],
  [TABLE_CODEC.name, TABLE_CODEC],
]);

/**
 * Whether `codec` can {@link ValueCodec.decode} a column or scalar of
 * Arrow type `type`. Matches against {@link ValueCodec.physicalTypes}
 * by type id, treating a dictionary as its value type (a dictionary is
 * just an encoding) — so a codec accepting `Utf8` accepts
 * `Dictionary(Utf8)` but still rejects `Dictionary(Int32)`. Used by the
 * value boundary to reject codec mis-tags early, with a clear error,
 * rather than as a confusing decode failure deep in a read.
 */
export function codecAcceptsType(codec: ValueCodec, type: DataType): boolean {
  const valueType = dictionaryValueType(type);
  if (codec.acceptsType) {
    return codec.acceptsType(valueType);
  }
  return codec.physicalTypes.some((accepted) => accepted.typeId === valueType.typeId);
}

/** Human-readable list of a codec's accepted physical type ids. */
export function codecAcceptedTypeIds(codec: ValueCodec): number[] {
  return codec.physicalTypes.map((t) => t.typeId);
}

/** The value type of a dictionary, or `type` itself when not a dictionary. */
export function dictionaryValueType(type: DataType): DataType {
  return type.typeId === Type.Dictionary ? (type as { dictionary: DataType }).dictionary : type;
}

/** Resolve a codec by name; throws if unknown. Spec-carrying callers use {@link resolveCodecSpec}. */
export function resolveValueCodec(name: string): ValueCodec {
  const codec = CODECS.get(name);
  if (!codec) {
    throw new Error(`Unknown value codec "${name}" (known: ${[...CODECS.keys()].join(', ')})`);
  }
  return codec;
}

/**
 * Encode a column's worth of logical values into their physical form,
 * preserving nulls. Throws a {@link CodecEncodeError} locating the
 * offending row. Used by the column-construction paths (`fromArray`,
 * `fromArrays`, `derive`/`map`) so a `codec` tag transparently builds
 * the right physical Arrow column.
 */
export function encodeColumnValues(
  codec: ValueCodec,
  values: readonly unknown[],
  config?: unknown,
): unknown[] {
  const { encode } = codec;
  if (!encode) {
    throw new Error(
      `the "${codec.name}" codec has no encoded form — its columns are built structurally ` +
        `and cannot be rebuilt from logical values; unnest the column first`,
    );
  }
  return values.map((value, index) => {
    if (value == null) {
      return null;
    }
    try {
      return encode(value, config);
    } catch (cause) {
      throw new CodecEncodeError({ codec: codec.name, index, value, cause });
    }
  });
}
