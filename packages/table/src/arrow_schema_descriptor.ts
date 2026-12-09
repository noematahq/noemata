import {
  Type,
  int,
  float,
  binary,
  utf8,
  bool,
  decimal,
  date,
  time,
  timestamp,
  interval,
  list,
  struct,
  union,
  fixedSizeBinary,
  duration,
  largeBinary,
  largeUtf8,
  largeList,
  runEndEncoded,
  binaryView,
  utf8View,
  listView,
  largeListView,
  dictionary,
  nullType,
} from '@uwdata/flechette';
import type {
  DataType,
  Field,
  Schema,
  IntBitWidth,
  Precision_,
  DateUnit_,
  TimeUnit_,
  IntervalUnit_,
  UnionMode_,
} from '@uwdata/flechette';

/** Arrow types without constructor functions or builder callbacks. */
export type ArrowTypeDescriptor =
  | { type_id: 0 | 1 | 4 | 5 | 6 | 19 | 20 | 23 | 24 }
  | { type_id: 2; bit_width: IntBitWidth; signed: boolean }
  | { type_id: 3; precision: Precision_ }
  | { type_id: 7; precision: number; scale: number; bit_width: 32 | 64 | 128 | 256 }
  | { type_id: 8; unit: DateUnit_ }
  | { type_id: 9 | 18; unit: TimeUnit_ }
  | { type_id: 10; unit: TimeUnit_; timezone: string | null }
  | { type_id: 11; unit: IntervalUnit_ }
  | { type_id: 12 | 21 | 25 | 26; children: [ArrowFieldDescriptor] }
  | { type_id: 13; children: ArrowFieldDescriptor[] }
  | { type_id: 14; mode: UnionMode_; type_ids: number[]; children: ArrowFieldDescriptor[] }
  | { type_id: 15; stride: number }
  | { type_id: 16; stride: number; children: ArrowFieldDescriptor[] }
  | { type_id: 17; keys_sorted: boolean; children: [ArrowFieldDescriptor] }
  | { type_id: 22; children: [ArrowFieldDescriptor, ArrowFieldDescriptor] }
  | {
      type_id: -1;
      id: number;
      ordered: boolean;
      indices: { bit_width: IntBitWidth; signed: boolean };
      dictionary: ArrowTypeDescriptor;
    };

export interface ArrowFieldDescriptor {
  name: string;
  type: ArrowTypeDescriptor;
  nullable: boolean;
  metadata: Field['metadata'];
}

export interface ArrowSchemaDescriptor extends Omit<Schema, 'fields'> {
  fields: ArrowFieldDescriptor[];
}

const encodedTypes = new WeakMap<DataType, ArrowTypeDescriptor>();
const decodedTypes = new WeakMap<ArrowTypeDescriptor, DataType>();

/** Preserve field metadata and dictionary identity without serializing functions. */
export function describeArrowSchema(schema: Schema): ArrowSchemaDescriptor {
  return { ...schema, fields: schema.fields.map(describeField) };
}

/** Restore schema types without creating columns or reading their buffers. */
export function restoreArrowSchema(schema: ArrowSchemaDescriptor): Schema {
  return { ...schema, fields: schema.fields.map(restoreField) };
}

function describeField(field: Field): ArrowFieldDescriptor {
  return { ...field, type: describeArrowType(field.type) };
}

function restoreField(field: ArrowFieldDescriptor): Field {
  return { ...field, type: restoreArrowType(field.type) };
}

/** Describe a column or nested batch type; equal type objects share one descriptor. */
export function describeArrowType(type: DataType): ArrowTypeDescriptor {
  let descriptor = encodedTypes.get(type);
  if (descriptor === undefined) {
    descriptor = describeType(type);
    encodedTypes.set(type, descriptor);
  }
  return descriptor;
}

function describeType(type: DataType): ArrowTypeDescriptor {
  switch (type.typeId) {
    case Type.Dictionary:
      return {
        type_id: type.typeId,
        id: type.id,
        ordered: type.ordered,
        indices: { bit_width: type.indices.bitWidth, signed: type.indices.signed },
        dictionary: describeArrowType(type.dictionary),
      };
    case Type.Int:
      return { type_id: type.typeId, bit_width: type.bitWidth, signed: type.signed };
    case Type.Float:
      return { type_id: type.typeId, precision: type.precision };
    case Type.Decimal:
      return {
        type_id: type.typeId,
        precision: type.precision,
        scale: type.scale,
        bit_width: type.bitWidth,
      };
    case Type.Date:
      return { type_id: type.typeId, unit: type.unit };
    case Type.Time:
    case Type.Duration:
      return { type_id: type.typeId, unit: type.unit };
    case Type.Interval:
      return { type_id: type.typeId, unit: type.unit };
    case Type.Timestamp:
      return { type_id: type.typeId, unit: type.unit, timezone: type.timezone };
    case Type.List:
    case Type.LargeList:
    case Type.ListView:
    case Type.LargeListView:
      return { type_id: type.typeId, children: [describeField(type.children[0])] };
    case Type.Struct:
      return { type_id: type.typeId, children: type.children.map(describeField) };
    case Type.Union:
      return {
        type_id: type.typeId,
        mode: type.mode,
        type_ids: type.typeIds,
        children: type.children.map(describeField),
      };
    case Type.FixedSizeBinary:
      return { type_id: type.typeId, stride: type.stride };
    case Type.FixedSizeList:
      return {
        type_id: type.typeId,
        stride: type.stride,
        children: type.children.map(describeField),
      };
    case Type.Map:
      return {
        type_id: type.typeId,
        keys_sorted: type.keysSorted,
        children: [describeField(type.children[0])],
      };
    case Type.RunEndEncoded:
      return {
        type_id: type.typeId,
        children: [describeField(type.children[0]), describeField(type.children[1])],
      };
    default:
      return { type_id: type.typeId };
  }
}

/** Restore the local constructors of a structured-cloned Arrow type. */
export function restoreArrowType(type: ArrowTypeDescriptor): DataType {
  let restored = decodedTypes.get(type);
  if (restored === undefined) {
    restored = restoreType(type);
    decodedTypes.set(type, restored);
  }
  return restored;
}

function restoreType(type: ArrowTypeDescriptor): DataType {
  switch (type.type_id) {
    case Type.NONE:
      return { typeId: Type.NONE };
    case Type.Null:
      return nullType();
    case Type.Int:
      return int(type.bit_width, type.signed);
    case Type.Float:
      return float(type.precision);
    case Type.Binary:
      return binary();
    case Type.Utf8:
      return utf8();
    case Type.Bool:
      return bool();
    case Type.Decimal:
      return decimal(type.precision, type.scale, type.bit_width);
    case Type.Date:
      return date(type.unit);
    case Type.Time:
      return time(type.unit);
    case Type.Timestamp:
      return timestamp(type.unit, type.timezone);
    case Type.Interval:
      return interval(type.unit);
    case Type.List:
      return list(restoreField(type.children[0]));
    case Type.Struct:
      return struct(type.children.map(restoreField));
    case Type.Union:
      return union(type.mode, type.children.map(restoreField), type.type_ids);
    case Type.FixedSizeBinary:
      return fixedSizeBinary(type.stride);
    case Type.FixedSizeList:
      return {
        typeId: Type.FixedSizeList,
        stride: type.stride,
        children: type.children.map(restoreField),
      };
    case Type.Map:
      return {
        typeId: Type.Map,
        keysSorted: type.keys_sorted,
        children: [restoreField(type.children[0])],
        offsets: Int32Array,
      };
    case Type.Duration:
      return duration(type.unit);
    case Type.LargeBinary:
      return largeBinary();
    case Type.LargeUtf8:
      return largeUtf8();
    case Type.LargeList:
      return largeList(restoreField(type.children[0]));
    case Type.RunEndEncoded:
      return runEndEncoded(restoreField(type.children[0]), restoreField(type.children[1]));
    case Type.BinaryView:
      return binaryView();
    case Type.Utf8View:
      return utf8View();
    case Type.ListView:
      return listView(restoreField(type.children[0]));
    case Type.LargeListView:
      return largeListView(restoreField(type.children[0]));
    case Type.Dictionary:
      return dictionary(
        restoreArrowType(type.dictionary),
        int(type.indices.bit_width, type.indices.signed),
        type.ordered,
        type.id,
      );
  }
}
