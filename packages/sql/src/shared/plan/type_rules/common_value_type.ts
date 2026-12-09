import { scalarType, type InMemoryValueType } from '../in_memory_type.ts';

/** Find an exact common representation; unsupported widening requires database execution. */
export function commonValueType(
  types: readonly InMemoryValueType[],
): InMemoryValueType | undefined {
  const present = types.filter((type) => !('null' in type.value));
  const nullable = types.some((type) => type.nullable || 'null' in type.value);
  if (present.length === 0) {
    return { value: { null: {} }, nullable: true };
  }
  const first = present[0]!;
  if (
    ['string', 'boolean', 'temporal'].includes(scalarType(first)) &&
    present.every((type) => scalarType(type) === scalarType(first))
  ) {
    return { ...first, nullable };
  }
  if (present.some((type) => 'map' in type.value)) {
    // Maps unify only with an equal map type. A map cell is never NULL, so a
    // NULL operand leaves the result to the dialect.
    return !nullable && present.every((type) => sameMapType(type, first)) ? first : undefined;
  }
  if (present.some((type) => 'list' in type.value)) {
    // Lists unify element-wise; an empty array's `null` element type
    // yields to the others, so `coalesce(<list>, [])` keeps the list's type.
    const elements = present.flatMap((type) =>
      'list' in type.value ? [type.value.list.element] : [],
    );
    if (elements.length !== present.length) {
      return undefined;
    }
    const element = commonListElementType(elements);
    return element === undefined ? undefined : { value: { list: { element } }, nullable };
  }
  // ClickHouse stores `Bool` internally as `UInt8` (0/1), and a mixed
  // `Bool + integer` operand set unifies to the widened integer — matching
  // CH's silent coercion. Treat booleans as `UInt8` for the widening rule so
  // a shape like `coalesce(Nullable(Bool), 0)` plans locally with an
  // integer common type.
  const integers = [
    ...present.flatMap((type) => ('integer' in type.value ? [type.value.integer] : [])),
    ...present.flatMap((type) =>
      'boolean' in type.value ? [{ bits: 8 as const, signed: false }] : [],
    ),
  ];
  const floats = present.flatMap((type) => ('float' in type.value ? [type.value.float] : []));
  if (integers.length + floats.length !== present.length) {
    return undefined;
  }
  if (floats.length > 0) {
    // ClickHouse silently widens an integer operand to `Float64` alongside
    // any float — including `Int64`/`UInt64`, at the cost of precision on
    // values above 2^53. Match that here; downstream cast, arithmetic and
    // aggregate readers coerce with `Number(bigint)`.
    return {
      value: {
        float: {
          bits:
            integers.some((type) => type.bits > 16) ||
            integers.some((type) => type.bits === 64) ||
            floats.some((type) => type.bits === 64)
              ? 64
              : 32,
        },
      },
      nullable,
    };
  }
  const signed = integers.some((type) => type.signed);
  const required = Math.max(
    ...integers.map((type) => type.bits + (signed && !type.signed ? 1 : 0)),
  );
  const bits = ([8, 16, 32, 64] as const).find((bits) => bits >= required);
  return bits === undefined ? undefined : { value: { integer: { bits, signed } }, nullable };
}

/**
 * Whether `type` and `other` are the same map of strings to strings, the only
 * maps the executor holds.
 */
function sameMapType(type: InMemoryValueType, other: InMemoryValueType): boolean {
  if (!('map' in type.value) || !('map' in other.value)) {
    return false;
  }
  const a = type.value.map;
  const b = other.value.map;
  return (
    scalarType(a.key) === scalarType(b.key) &&
    a.key.nullable === b.key.nullable &&
    scalarType(a.value) === scalarType(b.value) &&
    a.value.nullable === b.value.nullable &&
    scalarType(a.key) === 'string' &&
    scalarType(a.value) === 'string'
  );
}

/**
 * The element type of the union of lists with these element types: an empty
 * array's `null` element type yields to the others, so `coalesce(<list>, [])`
 * and `arrayConcat([], <list>)` keep the list's own element type.
 */
export function commonListElementType(
  elements: readonly InMemoryValueType[],
): InMemoryValueType | undefined {
  const typed = elements.filter((element) => !('null' in element.value));
  if (
    typed.some((element) => 'integer' in element.value && element.value.integer.bits === 64) &&
    typed.some((element) => 'float' in element.value)
  ) {
    // No float represents every 64-bit integer, and ClickHouse refuses the
    // array supertype rather than widening.
    return undefined;
  }
  return typed.length === 0 ? elements[0] : commonValueType(typed);
}
