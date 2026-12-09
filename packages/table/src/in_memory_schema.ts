import { Precision, Type } from '@uwdata/flechette';
import type { DataType, Field } from '@uwdata/flechette';
import {
  floatValueType,
  integerValueType,
  sameValueType,
  scalarValueType,
  stringMapValueType,
  temporalValueType,
  type InMemoryValueType,
} from '@noemata/sql/plan/in_memory_type.ts';
import { nodeAccounting } from '@noemata/sql/node_accounting.ts';
import type { InMemorySchema } from '@noemata/sql/plan/query_plan.ts';
import { dictionaryValueType } from '@noemata/table/value_codec.ts';
import type { ColumnMeta } from '@noemata/table/value_meta.ts';

/**
 * Maximum number of distinct schemas retained for reuse. The lookup after the
 * last one is stored starts again from an empty trie.
 */
const MAX_SCHEMAS = 512;

/**
 * A column's value type, or the Arrow type ID of an opaque column. Field lists
 * with equal names and classes in the same order produce equal schemas.
 */
type ColumnClass = InMemoryValueType | number;

/**
 * Stores schemas by their ordered column names and classes. Each level records
 * one next column directly and keeps additional columns in a map.
 */
class SchemaLevel {
  /** The schema for the field list ending at this level, once described. */
  schema: InMemorySchema | undefined = undefined;
  #name: string | undefined = undefined;
  #class: ColumnClass | undefined = undefined;
  #next: SchemaLevel | undefined = undefined;
  #others: Map<string, Map<ColumnClass, SchemaLevel>> | undefined = undefined;

  /** Returns the level for a column named `name` with class `columnClass`. */
  next(name: string, columnClass: ColumnClass): SchemaLevel {
    if (this.#next === undefined) {
      this.#name = name;
      this.#class = columnClass;
      return (this.#next = new SchemaLevel());
    }
    if (name === this.#name && columnClass === this.#class) {
      return this.#next;
    }
    const others = (this.#others ??= new Map());
    let byClass = others.get(name);
    if (byClass === undefined) {
      byClass = new Map();
      others.set(name, byClass);
    }
    let level = byClass.get(columnClass);
    if (level === undefined) {
      level = new SchemaLevel();
      byClass.set(columnClass, level);
    }
    return level;
  }
}

let root = new SchemaLevel();
let schemaCount = 0;

/**
 * Returns the in-memory planner schema for fields and codecs. Equal schemas
 * share one object, which callers must not mutate.
 *
 * Scalar predicates require a supported primitive Arrow type. Decimal columns
 * read as `number` and cannot be ordered. The `json` codec keeps string values
 * as JSON text; other codecs make columns opaque.
 *
 * Dictionary columns use their payload type. Timestamp columns have the
 * `temporal` type and are read through `epoch_millis` and `iso_timestamp`.
 */
export function inMemorySchemaOf(
  fields: readonly Field[],
  columnMeta: Readonly<Record<string, ColumnMeta>>,
): InMemorySchema {
  if (schemaCount >= MAX_SCHEMAS) {
    nodeAccounting?.engine?.recordSchemaReset();
    root = new SchemaLevel();
    schemaCount = 0;
  }
  let level = root;
  for (const field of fields) {
    level = level.next(
      field.name,
      fieldValueType(field, columnMeta[field.name]) ?? field.type.typeId,
    );
  }
  if (level.schema === undefined) {
    level.schema = buildSchema(fields, columnMeta);
    schemaCount += 1;
  }
  return level.schema;
}

/**
 * Whether the schemas `left` and `right` describe the same columns, in the
 * same order, with the same types. {@link inMemorySchemaOf} returns
 * different objects for equal schemas after it resets its table of schemas,
 * and for every table with a dictionary of lists.
 */
export function equalInMemorySchemas(left: InMemorySchema, right: InMemorySchema): boolean {
  if (left === right) {
    return true;
  }
  if (
    !equalSets(left.columns, right.columns) ||
    !equalSets(left.unorderable, right.unorderable) ||
    left.scalar_types.size !== right.scalar_types.size
  ) {
    return false;
  }
  for (const [name, type] of left.scalar_types) {
    const other = right.scalar_types.get(name);
    if (other === undefined || !sameValueType(type, other)) {
      return false;
    }
  }
  const opaque = left.opaque_type_ids;
  const otherOpaque = right.opaque_type_ids;
  if (opaque === undefined || otherOpaque === undefined) {
    return opaque === otherOpaque;
  }
  if (opaque.size !== otherOpaque.size) {
    return false;
  }
  for (const [name, typeId] of opaque) {
    if (otherOpaque.get(name) !== typeId) {
      return false;
    }
  }
  return true;
}

/** Whether `left` and `right` hold the same names in the same order. */
function equalSets(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left.size !== right.size) {
    return false;
  }
  const names = right.values();
  for (const name of left) {
    if (names.next().value !== name) {
      return false;
    }
  }
  return true;
}

/**
 * Returns a value type for columns the executor can compute over. Returns
 * `undefined` for opaque columns. Equal value types share an object, except
 * for dictionaries of lists.
 */
function fieldValueType(field: Field, meta: ColumnMeta | undefined): InMemoryValueType | undefined {
  const codec = meta?.codec;
  if (codec !== undefined && codec !== 'json') {
    return undefined;
  }
  const type = dictionaryValueType(field.type);
  const scalar = scalarColumnType(type, field.nullable);
  if (scalar !== undefined) {
    return scalar;
  }
  if (type.typeId === Type.Timestamp) {
    return zonedValueType(type.timezone || undefined, field.nullable);
  }
  if (type.typeId === Type.List) {
    const element = listElementValueType(type.children[0]!);
    if (element === undefined) {
      return undefined;
    }
    // A dictionary of lists can be ordered and a list column cannot, so only
    // list columns share descriptors and schemas.
    return field.type.typeId === Type.List
      ? listValueType(element, field.nullable)
      : { value: { list: { element } }, nullable: field.nullable };
  }
  if (field.type.typeId === Type.Map && !field.nullable) {
    return stringMapType(field.type.children[0]!);
  }
  return undefined;
}

/**
 * Returns the type of a map whose entries hold non-null string keys and
 * string values; other maps remain opaque. Dictionary keys and values use
 * their payload type.
 */
function stringMapType(entries: Field): InMemoryValueType | undefined {
  if (entries.type.typeId !== Type.Struct) {
    return undefined;
  }
  const [key, value] = entries.type.children;
  if (key === undefined || value === undefined || key.nullable) {
    return undefined;
  }
  return isString(dictionaryValueType(key.type)) && isString(dictionaryValueType(value.type))
    ? stringMapValueType(value.nullable)
    : undefined;
}

function isString(type: DataType): boolean {
  return type.typeId === Type.Utf8 || type.typeId === Type.LargeUtf8;
}

/** Returns whether a decimal, list or map column cannot be ordered. */
function isUnorderable(field: Field): boolean {
  return (
    field.type.typeId === Type.Decimal ||
    field.type.typeId === Type.List ||
    field.type.typeId === Type.Map
  );
}

/** Frozen descriptors without and with nullability. */
type SharedTypes = readonly [notNull: InMemoryValueType, nullable: InMemoryValueType];

/** List types by element type. Element types are shared scalar descriptors. */
const LIST_TYPES = new Map<InMemoryValueType, SharedTypes>();

/** Temporal types by zone, for zones other than UTC. */
const ZONED_TYPES = new Map<string, SharedTypes>();

function listValueType(element: InMemoryValueType, nullable: boolean): InMemoryValueType {
  let types = LIST_TYPES.get(element);
  if (types === undefined) {
    const value = Object.freeze({ list: Object.freeze({ element }) });
    types = [Object.freeze({ value, nullable: false }), Object.freeze({ value, nullable: true })];
    LIST_TYPES.set(element, types);
  }
  return types[nullable ? 1 : 0];
}

function zonedValueType(timezone: string | undefined, nullable: boolean): InMemoryValueType {
  if (timezone === undefined || timezone === 'UTC') {
    return temporalValueType(timezone, nullable);
  }
  let types = ZONED_TYPES.get(timezone);
  if (types === undefined) {
    types = [
      Object.freeze(temporalValueType(timezone, false)),
      Object.freeze(temporalValueType(timezone, true)),
    ];
    ZONED_TYPES.set(timezone, types);
  }
  return types[nullable ? 1 : 0];
}

function buildSchema(
  fields: readonly Field[],
  columnMeta: Readonly<Record<string, ColumnMeta>>,
): InMemorySchema {
  const columns = new Set<string>();
  const unorderable = new Set<string>();
  const scalarTypes = new Map<string, InMemoryValueType>();
  const opaqueTypeIds = new Map<string, number>();
  for (const field of fields) {
    columns.add(field.name);
    const type = fieldValueType(field, columnMeta[field.name]);
    if (type !== undefined) {
      scalarTypes.set(field.name, type);
    }
    if (isUnorderable(field)) {
      unorderable.add(field.name);
    }
    if (!scalarTypes.has(field.name)) {
      opaqueTypeIds.set(field.name, field.type.typeId);
    }
  }
  return {
    columns,
    unorderable,
    scalar_types: scalarTypes,
    opaque_type_ids: opaqueTypeIds,
  };
}

/**
 * Returns the element type of a list of integers narrower than 64 bits,
 * floats, strings, or booleans. Dictionary elements use their payload type.
 * Other elements, including 64-bit integers, timestamps, and nested lists,
 * remain opaque.
 */
function listElementValueType(element: Field): InMemoryValueType | undefined {
  const type = dictionaryValueType(element.type);
  return type.typeId === Type.Int && type.bitWidth === 64
    ? undefined
    : scalarColumnType(type, element.nullable);
}

/** Returns the value type for integers, non-half floats, strings, and booleans. */
function scalarColumnType(type: DataType, nullable: boolean): InMemoryValueType | undefined {
  if (type.typeId === Type.Int) {
    return integerValueType(type.bitWidth, type.signed, nullable);
  }
  if (type.typeId === Type.Float) {
    return type.precision === Precision.HALF
      ? undefined
      : floatValueType(type.precision === Precision.SINGLE ? 32 : 64, nullable);
  }
  if (type.typeId === Type.Utf8 || type.typeId === Type.LargeUtf8) {
    return scalarValueType('string', nullable);
  }
  if (type.typeId === Type.Bool) {
    return scalarValueType('boolean', nullable);
  }
  return undefined;
}
