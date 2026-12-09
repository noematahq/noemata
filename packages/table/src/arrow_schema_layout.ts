import {
  Endianness,
  Type,
  Version,
  type DataType,
  type Field,
  type Schema,
} from '@uwdata/flechette';

/** Compare transport layouts without hashing or reading schema-level occurrence metadata. */
export function sameArrowSchemaLayout(left: Schema, right: Schema): boolean {
  return (
    (left.version ?? Version.V5) === (right.version ?? Version.V5) &&
    (left.endianness ?? Endianness.Little) === (right.endianness ?? Endianness.Little) &&
    sameFields(left.fields, right.fields)
  );
}

function sameFields(left: readonly Field[], right: readonly Field[]): boolean {
  return (
    left === right ||
    (left.length === right.length &&
      left.every((field, index) => {
        const other = right[index]!;
        return (
          field === other ||
          (field.name === other.name &&
            field.nullable === other.nullable &&
            sameMetadata(field.metadata, other.metadata) &&
            sameArrowType(field.type, other.type))
        );
      }))
  );
}

function sameMetadata(left: Field['metadata'], right: Field['metadata']): boolean {
  if (left === right) {
    return true;
  }
  if (left === null || right === null || left.size !== right.size) {
    return false;
  }
  const entries = right.entries();
  for (const [key, value] of left) {
    const other = entries.next().value!;
    if (other[0] !== key || other[1] !== value) {
      return false;
    }
  }
  return true;
}

/** Whether two Arrow types have one layout, child field names and metadata included. */
export function sameArrowType(left: DataType, right: DataType): boolean {
  if (left === right) {
    return true;
  }
  if (left.typeId !== right.typeId) {
    return false;
  }
  if (
    'children' in left &&
    (!('children' in right) || !sameFields(left.children, right.children))
  ) {
    return false;
  }
  switch (left.typeId) {
    case Type.Dictionary:
      return (
        right.typeId === Type.Dictionary &&
        left.ordered === right.ordered &&
        sameArrowType(left.indices, right.indices) &&
        sameArrowType(left.dictionary, right.dictionary)
      );
    case Type.Int:
      return (
        right.typeId === Type.Int &&
        left.bitWidth === right.bitWidth &&
        left.signed === right.signed
      );
    case Type.Float:
      return right.typeId === Type.Float && left.precision === right.precision;
    case Type.Decimal:
      return (
        right.typeId === Type.Decimal &&
        left.precision === right.precision &&
        left.scale === right.scale &&
        left.bitWidth === right.bitWidth
      );
    case Type.Timestamp:
      return (
        right.typeId === Type.Timestamp &&
        left.unit === right.unit &&
        left.timezone === right.timezone
      );
    case Type.Time:
      return (
        right.typeId === Type.Time && left.unit === right.unit && left.bitWidth === right.bitWidth
      );
    case Type.Date:
    case Type.Duration:
    case Type.Interval:
      return 'unit' in right && left.unit === right.unit;
    case Type.FixedSizeBinary:
    case Type.FixedSizeList:
      return 'stride' in right && left.stride === right.stride;
    case Type.Map:
      return right.typeId === Type.Map && left.keysSorted === right.keysSorted;
    case Type.Union:
      return (
        right.typeId === Type.Union &&
        left.mode === right.mode &&
        left.typeIds.length === right.typeIds.length &&
        left.typeIds.every((id, index) => id === right.typeIds[index])
      );
    default:
      return true;
  }
}
