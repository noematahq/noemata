import { DateUnit, TimeUnit, Type } from '@uwdata/flechette';
import type {
  DataType,
  DateType,
  DecimalType,
  DictionaryType,
  Field,
  FixedSizeBinaryType,
  FixedSizeListType,
  FloatType,
  IntType,
  LargeListType,
  ListType,
  MapType,
  StructType,
  TimestampType,
} from '@uwdata/flechette';
import { encodeArrowIPC } from '@noemata/table/arrow_ipc.ts';
import type { Table } from '@noemata/table/table.ts';
import {
  InvalidExternalTableFieldError,
  UnsupportedArrowTypeError,
} from './clickhouse_external_table_errors.ts';

/**
 * ClickHouse-specific descriptor for sending a table alongside a query
 * via the external data API.
 *
 * Sent as `multipart/form-data`:
 * - `name` → form field name and SQL table identifier
 * - `structure` → `col1 Type1, col2 Type2` ClickHouse column definitions
 * - `data` → Arrow IPC stream bytes
 *
 * The format is declared via `<name>_format=ArrowStream` in query params.
 * Even though ArrowStream is self-describing, the CH external data API
 * requires `_structure` or `_types` to be provided.
 */
export interface ClickHouseExternalTable {
  /** Table name — used as both the form field name and the SQL identifier. */
  name: string;
  /** ClickHouse column structure string: `col1 Type1, col2 Type2`. */
  structure: string;
  /** Arrow IPC stream bytes. */
  data: Uint8Array;
}

/**
 * Convert a `Table` to a `ClickHouseExternalTable` descriptor
 * suitable for uploading via ClickHouse's external data API.
 *
 * Serializes the Arrow table to IPC stream format and derives
 * the CH structure string from the Arrow schema.
 */
export function dataTableToClickHouseExternal(name: string, table: Table): ClickHouseExternalTable {
  const arrow = table.toArrow();
  const structure = arrowFieldsToClickHouseStructure(arrow.schema.fields);
  return { name, structure, data: encodeArrowIPC(arrow) };
}

/**
 * Convert an Arrow schema's fields to a ClickHouse structure string.
 *
 * Scalar columns preserve Arrow nullability. Nested columns retain leaf
 * nullability because ClickHouse cannot wrap an Array, Tuple, or Map in Nullable.
 *
 * Throws for unsupported Arrow types.
 */
function arrowFieldsToClickHouseStructure(fields: Field[]): string {
  assertDistinctNames(
    fields.map((f) => f.name),
    '',
  );
  return fields
    .map((f) => `${quoteFieldName(f.name, f.name)} ${arrowTypeToClickHouse(f, f.name)}`)
    .join(', ');
}

/**
 * Map a single Arrow field to a ClickHouse type string.
 *
 * Note: Flechette's `field()` defaults `nullable` to `true`, and
 * `tableFromArrays` / `tableFromColumns` never override it.  This
 * means tables constructed with `tableFromArrays` will always
 * produce `Nullable(Type)` in the structure string, even for
 * typed-array columns that have `nullCount === 0`.  If the SQL
 * requires a non‑nullable type (e.g. inside `Array()`), use
 * `assumeNotNull()` on the ClickHouse side, or build the table
 * with an explicit schema that sets `nullable: false`.
 *
 * Nested types are the exception: ClickHouse rejects
 * `Nullable(Tuple(…))` / `Nullable(Array(…))` / `Nullable(Map(…))`
 * outright, so they are never wrapped.  Nullability rides on the leaf
 * fields inside them instead — which is where the recursion puts it —
 * and a null nested row reads back as that type's default: a tuple of
 * per-element defaults (`null` only where the element is itself
 * nullable), or an empty array.
 *
 * `path` is the dotted field path used in errors, so a bad leaf inside a
 * nested column can be located.
 */
function arrowTypeToClickHouse(field: Field, path: string): string {
  const type = resolveDictionary(field.type);
  const nested = nestedArrowTypeToClickHouse(type, path);
  if (nested !== undefined) {
    return nested;
  }
  const base = arrowTypeIdToClickHouse(type, path);
  if (field.nullable) {
    return `Nullable(${base})`;
  }
  return base;
}

/** Dictionary-encoded data takes the ClickHouse type of its decoded values. */
function resolveDictionary(type: DataType): DataType {
  if (type.typeId === Type.Dictionary) {
    return resolveDictionary((type as DictionaryType).dictionary);
  }
  return type;
}

/**
 * ClickHouse equivalents for Arrow's nested types, or `undefined` when
 * `type` isn't one — leaving the caller's flat mapping (and its throw for
 * unmapped types) in charge.
 *
 * Nested columns reach here from two directions: `@expr/cel` builds a
 * `Struct` for a map literal and a `List` for a list literal, and a table
 * read back out of ClickHouse carries `Tuple`/`Array`/`Map` columns as
 * Arrow `Struct`/`List`/`Map`. Both can become the `from:` of a query.
 */
function nestedArrowTypeToClickHouse(type: DataType, path: string): string | undefined {
  switch (type.typeId) {
    case Type.Struct: {
      const children = (type as StructType).children;
      if (children.length === 0) {
        // `Tuple()` parses, but no element can ever be read off it.
        throw new InvalidExternalTableFieldError(
          path,
          'a struct with no fields has no ClickHouse equivalent',
        );
      }
      assertDistinctNames(
        children.map((child) => child.name),
        path,
      );
      const elements = children.map((child) => {
        const childPath = `${path}.${child.name}`;
        return `${quoteFieldName(child.name, childPath)} ${arrowTypeToClickHouse(child, childPath)}`;
      });
      return `Tuple(${elements.join(', ')})`;
    }
    case Type.List:
    case Type.LargeList:
    case Type.FixedSizeList: {
      const [element] = (type as ListType | LargeListType | FixedSizeListType).children;
      if (!element) {
        throw new InvalidExternalTableFieldError(path, 'list type carries no element field');
      }
      return `Array(${arrowTypeToClickHouse(element, `${path}[]`)})`;
    }
    case Type.Map: {
      // An Arrow map's single child is a struct of `key` / `value`.
      const entries = (type as MapType).children[0]?.type;
      const [keyField, valueField] =
        entries?.typeId === Type.Struct ? (entries as StructType).children : [];
      if (!keyField || !valueField) {
        throw new InvalidExternalTableFieldError(
          path,
          'map type is not a key/value struct, so it has no ClickHouse Map equivalent',
        );
      }
      // ClickHouse rejects a Nullable map key, and so does the Arrow reader —
      // and the nullability lives in the Arrow schema, which the structure
      // string cannot override. Refuse here rather than ship bytes ClickHouse
      // will reject with an opaque arrow-cpp error.
      if (keyField.nullable) {
        throw new InvalidExternalTableFieldError(
          `${path}.key`,
          'a ClickHouse Map key cannot be nullable — rebuild the column with a non-nullable key field',
        );
      }
      const key = arrowTypeToClickHouse(keyField, `${path}.key`);
      return `Map(${key}, ${arrowTypeToClickHouse(valueField, `${path}.value`)})`;
    }
    default:
      return undefined;
  }
}

/**
 * ClickHouse requires tuple element names to be unique; Arrow permits
 * duplicate struct children, and would otherwise fail server-side with a
 * `DUPLICATE_COLUMN` error naming neither the column nor the table.
 */
function assertDistinctNames(names: string[], path: string): void {
  const seen = new Set<string>();
  for (const name of names) {
    if (seen.has(name)) {
      throw new InvalidExternalTableFieldError(
        path ? `${path}.${name}` : name,
        'duplicate field name — ClickHouse tuple element names must be unique',
      );
    }
    seen.add(name);
  }
}

/**
 * Back-quote a field name unless it is already a plain identifier,
 * mirroring ClickHouse's own formatter.
 *
 * Names are load-bearing: ClickHouse matches an Arrow schema's fields to
 * the declared structure *by name* — for top-level columns and tuple
 * elements alike — and fills a non-matching one with nulls rather than
 * reporting it. Field names come from map keys (`service.name`), so a
 * name that needs quoting has to survive into the structure string
 * intact. Inside back quotes ClickHouse un-escapes C-style backslash
 * sequences and reads a doubled backtick as a literal one.
 *
 * Two names have no valid spelling at all and are refused rather than
 * emitted: the empty string (an empty back-quoted identifier does not
 * parse) and `null` (reserved — it collides with the subcolumn name for
 * Nullable null maps, quoted or not).
 */
function quoteFieldName(name: string, path: string): string {
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    if (name === 'null') {
      throw new InvalidExternalTableFieldError(
        path,
        '`null` is a reserved ClickHouse tuple element name — rename the field (`NULL` and `nUll` are accepted)',
      );
    }
    return name;
  }
  if (name === '') {
    throw new InvalidExternalTableFieldError(
      path,
      'ClickHouse has no spelling for an empty field name',
    );
  }
  return `\`${name.replace(/\\/g, '\\\\').replace(/`/g, '``')}\``;
}

function arrowTypeIdToClickHouse(type: DataType, path: string): string {
  switch (type.typeId) {
    case Type.Int: {
      const intType = type as IntType;
      switch (intType.bitWidth) {
        case 8:
          return intType.signed ? 'Int8' : 'UInt8';
        case 16:
          return intType.signed ? 'Int16' : 'UInt16';
        case 32:
          return intType.signed ? 'Int32' : 'UInt32';
        case 64:
          return intType.signed ? 'Int64' : 'UInt64';
        default:
          throw new Error(`Unsupported Arrow Int bitWidth: ${intType.bitWidth}`);
      }
    }
    case Type.Float: {
      const floatType = type as FloatType;
      switch (floatType.precision) {
        case 1:
          return 'Float32';
        case 2:
          return 'Float64';
        default:
          throw new Error(`Unsupported Arrow Float precision: ${floatType.precision}`);
      }
    }
    case Type.Utf8:
    case Type.LargeUtf8:
    case Type.Binary:
    case Type.LargeBinary:
      return 'String';
    case Type.Bool:
      return 'Bool';
    case Type.Date:
      // `Date` is a UInt16 day offset from 1970 — it wraps anything
      // outside 1970..2149 silently, so day-unit dates take `Date32`.
      // A millisecond-unit date (Arrow Date64) carries a time to keep.
      return (type as DateType).unit === DateUnit.DAY ? 'Date32' : 'DateTime64(3)';
    case Type.Timestamp: {
      const temporal = type as TimestampType;
      const timezone = `, '${(temporal.timezone || 'UTC').replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
      return `DateTime64(${timestampPrecision(temporal)}${timezone})`;
    }
    case Type.Decimal: {
      const decType = type as DecimalType;
      return `Decimal(${decType.precision}, ${decType.scale})`;
    }
    case Type.FixedSizeBinary: {
      const { stride } = type as FixedSizeBinaryType;
      // ClickHouse emits both `UUID` and `FixedString(16)` as Arrow
      // FixedSizeBinary(16) with nothing to tell them apart, and guessing
      // wrong is either a hard cast error or silent byte reinterpretation.
      if (stride === UUID_BYTE_LENGTH) {
        throw new UnsupportedArrowTypeError(
          path,
          type.typeId,
          'A 16-byte FixedSizeBinary is ambiguous between ClickHouse UUID and FixedString(16); ' +
            'project it to String in the source query (e.g. `toString(id)`)',
        );
      }
      return `FixedString(${stride})`;
    }
    default:
      throw new UnsupportedArrowTypeError(path, type.typeId);
  }
}

/** ClickHouse UUIDs are 16 bytes, same as a `FixedString(16)`. */
const UUID_BYTE_LENGTH = 16;

/**
 * `DateTime64` precision matching the Arrow timestamp unit. Declaring a
 * coarser precision than the buffer carries silently truncates — which
 * matters because OTel timestamps are natively nanosecond.
 */
function timestampPrecision(type: TimestampType): number {
  switch (type.unit) {
    case TimeUnit.SECOND:
      return 0;
    case TimeUnit.MILLISECOND:
      return 3;
    case TimeUnit.MICROSECOND:
      return 6;
    case TimeUnit.NANOSECOND:
      return 9;
  }
}
