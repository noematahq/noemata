import type { InMemoryLiteral, InMemoryScalarType } from './query_plan.ts';

/**
 * Physical scalar representation and SQL nullability, independent of an
 * Arrow implementation. A `temporal` value is a Unix-milliseconds moment,
 * with an optional non-UTC display/calendar zone. Temporal instructions
 * preserve instants while applying dialect-selected conversion and interval rules.
 * A `list` value is an array of cells of the element type; the element
 * type carries the elements' own nullability, the outer `nullable` the
 * cell's. Only the list instructions and a column read produce or consume
 * one. A `map` value is an array of `[key, value]` pairs in entry order, as
 * an Arrow map cell reads; a key may occur more than once. A dialect's rules
 * decide which key and value types a map holds. Only the map instructions,
 * a column read and a projection produce or consume one.
 */
export interface InMemoryValueType {
  value:
    | { integer: { bits: 8 | 16 | 32 | 64; signed: boolean } }
    | { float: { bits: 32 | 64 } }
    | { string: Record<string, never> }
    | { boolean: Record<string, never> }
    | {
        temporal: {
          unit: 'millisecond';
          /** Absent means UTC, matching unzoned external timestamps at the database boundary. */
          timezone?: string;
        };
      }
    | { list: { element: InMemoryValueType } }
    | { map: { key: InMemoryValueType; value: InMemoryValueType } }
    | { null: Record<string, never> };
  nullable: boolean;
}

/**
 * The JavaScript representation used by scalar instructions. A `temporal`
 * cell is loaded as a JS `number` of epoch milliseconds, so shape lowerers
 * consume it as one; a `list` cell is an array, or a typed array when it
 * was read from an Arrow list of non-null numbers.
 */
export function scalarType(type: InMemoryValueType): InMemoryScalarType {
  const value = type.value;
  if ('integer' in value) {
    return value.integer.bits === 64 ? 'bigint' : 'number';
  }
  if ('float' in value) {
    return 'number';
  }
  if ('string' in value) {
    return 'string';
  }
  if ('boolean' in value) {
    return 'boolean';
  }
  if ('list' in value) {
    return 'list';
  }
  if ('map' in value) {
    return 'map';
  }
  return 'temporal' in value ? 'temporal' : 'null';
}

/**
 * Whether two value types are equal. Shared descriptors compare by identity;
 * a zoned temporal, list or map type, or a type a worker received, by its
 * fields.
 */
export function sameValueType(left: InMemoryValueType, right: InMemoryValueType): boolean {
  return left === right || (left.nullable === right.nullable && sameValue(left.value, right.value));
}

/**
 * Whether two value types have the same kind (integer, float, string,
 * boolean, temporal, list, map or NULL) and nullability, whatever their
 * widths, signedness, time zones and element types.
 */
export function sameValueTypeKind(left: InMemoryValueType, right: InMemoryValueType): boolean {
  return (
    left === right || (left.nullable === right.nullable && valueKind(left) === valueKind(right))
  );
}

function valueKind({ value }: InMemoryValueType): string {
  if ('integer' in value) {
    return 'integer';
  }
  if ('float' in value) {
    return 'float';
  }
  if ('string' in value) {
    return 'string';
  }
  if ('boolean' in value) {
    return 'boolean';
  }
  if ('temporal' in value) {
    return 'temporal';
  }
  if ('list' in value) {
    return 'list';
  }
  if ('map' in value) {
    return 'map';
  }
  return 'null';
}

/** Whether two value types are equal apart from their own nullability. */
export function sameValue(a: InMemoryValueType['value'], b: InMemoryValueType['value']): boolean {
  if (a === b) {
    return true;
  }
  if ('integer' in a) {
    return (
      'integer' in b && a.integer.bits === b.integer.bits && a.integer.signed === b.integer.signed
    );
  }
  if ('float' in a) {
    return 'float' in b && a.float.bits === b.float.bits;
  }
  if ('temporal' in a) {
    return 'temporal' in b && a.temporal.timezone === b.temporal.timezone;
  }
  if ('list' in a) {
    return 'list' in b && sameValueType(a.list.element, b.list.element);
  }
  if ('map' in a) {
    return (
      'map' in b && sameValueType(a.map.key, b.map.key) && sameValueType(a.map.value, b.map.value)
    );
  }
  if ('string' in a) {
    return 'string' in b;
  }
  if ('boolean' in a) {
    return 'boolean' in b;
  }
  return 'null' in b;
}

/**
 * One frozen descriptor per value type and nullability, for the types without
 * a parameter beyond their kind. Producers return these, so descriptors of
 * equal types compare by identity.
 */
type SharedTypes = readonly [notNull: InMemoryValueType, nullable: InMemoryValueType];

function sharedTypes(value: InMemoryValueType['value']): SharedTypes {
  const frozen = Object.freeze(value);
  return [
    Object.freeze({ value: frozen, nullable: false }),
    Object.freeze({ value: frozen, nullable: true }),
  ];
}

type IntegerBits = 8 | 16 | 32 | 64;

function integerTypes(signed: boolean): Readonly<Record<IntegerBits, SharedTypes>> {
  return {
    8: sharedTypes({ integer: { bits: 8, signed } }),
    16: sharedTypes({ integer: { bits: 16, signed } }),
    32: sharedTypes({ integer: { bits: 32, signed } }),
    64: sharedTypes({ integer: { bits: 64, signed } }),
  };
}

const SIGNED_TYPES = integerTypes(true);
const UNSIGNED_TYPES = integerTypes(false);
const FLOAT_32_TYPES = sharedTypes({ float: { bits: 32 } });
const FLOAT_64_TYPES = sharedTypes({ float: { bits: 64 } });
const STRING_TYPES = sharedTypes({ string: {} });
const BOOLEAN_TYPES = sharedTypes({ boolean: {} });
const UTC_TEMPORAL_TYPES = sharedTypes({ temporal: { unit: 'millisecond' } });
const NULL_TYPE = sharedTypes({ null: {} })[1];
/** `Map(String, String)` and `Map(String, Nullable(String))`; a map cell itself is never NULL. */
const STRING_MAP_TYPES = [
  sharedTypes({ map: { key: STRING_TYPES[0], value: STRING_TYPES[0] } })[0],
  sharedTypes({ map: { key: STRING_TYPES[0], value: STRING_TYPES[1] } })[0],
] as const;

/** The map of non-null string keys to string values, nullable when `nullableValues`. */
export function stringMapValueType(nullableValues: boolean): InMemoryValueType {
  return STRING_MAP_TYPES[nullableValues ? 1 : 0];
}

function shared(types: SharedTypes, nullable: boolean): InMemoryValueType {
  return types[nullable ? 1 : 0];
}

export function integerValueType(
  bits: IntegerBits,
  signed: boolean,
  nullable = false,
): InMemoryValueType {
  return shared((signed ? SIGNED_TYPES : UNSIGNED_TYPES)[bits], nullable);
}

export function floatValueType(bits: 32 | 64, nullable = false): InMemoryValueType {
  return shared(bits === 32 ? FLOAT_32_TYPES : FLOAT_64_TYPES, nullable);
}

/** A millisecond temporal type; a zone other than UTC gets a descriptor of its own. */
export function temporalValueType(
  timezone: string | undefined,
  nullable = false,
): InMemoryValueType {
  return timezone === undefined || timezone === 'UTC'
    ? shared(UTC_TEMPORAL_TYPES, nullable)
    : { value: { temporal: { unit: 'millisecond', timezone } }, nullable };
}

/** A scalar category's default representation, for literal and expression results. */
export function scalarValueType(
  type: Exclude<InMemoryScalarType, 'list' | 'map'>,
  nullable = false,
): InMemoryValueType {
  switch (type) {
    case 'number':
      return floatValueType(64, nullable);
    case 'bigint':
      return integerValueType(64, false, nullable);
    case 'string':
      return shared(STRING_TYPES, nullable);
    case 'boolean':
      return shared(BOOLEAN_TYPES, nullable);
    case 'temporal':
      return shared(UTC_TEMPORAL_TYPES, nullable);
    case 'null':
      return NULL_TYPE;
  }
}

/**
 * Infer an integer literal's smallest exact SQL width; floating literals
 * retain Float64. It returns the shared type objects without allocating, so
 * an executor compares the type of an execution's value by identity.
 */
export function literalValueType(value: InMemoryLiteral): InMemoryValueType {
  if (value === null) {
    return scalarValueType('null');
  }
  if (typeof value === 'number' && !Number.isSafeInteger(value)) {
    return scalarValueType('number');
  }
  if (typeof value === 'number' || typeof value === 'bigint') {
    // A bigint compares with a number exactly.
    return value < 0
      ? integerValueType(
          value >= -0x80 ? 8 : value >= -0x8000 ? 16 : value >= -0x80000000 ? 32 : 64,
          true,
        )
      : integerValueType(
          value < 0x100 ? 8 : value < 0x10000 ? 16 : value < 0x100000000 ? 32 : 64,
          false,
        );
  }
  return scalarValueType(typeof value === 'string' ? 'string' : 'boolean');
}
