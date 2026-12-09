import type { DataType, Field, Schema } from '@uwdata/flechette';
import { Type } from '@uwdata/flechette';
import { encodeSchema } from '@uwdata/flechette/src/encode/schema.js';
import { encodeMetadata } from '@uwdata/flechette/src/encode/metadata.js';
import { MemorySink } from '@uwdata/flechette/src/encode/sink.js';
import { readObject, readOffset, readInt32 } from '@uwdata/flechette/src/util/read.js';
import { ArrowIPCBuilder } from './arrow_ipc_builder.ts';
import { arrowTransportSchemas, type ArrowTransportSchema } from './arrow_transport_schema.ts';

interface FieldPrefix {
  bytes: Uint8Array;
  vtables: number[];
  alignment: number;
}

const prefixes = new WeakMap<ArrowTransportSchema, Map<string, FieldPrefix>>();
const littleEndian = new Uint16Array(new Uint8Array([1, 0]).buffer)[0] === 1;

/** Write cached immutable fields followed by this table's current schema metadata. */
export function encodeArrowIPCSchema(
  builder: ArrowIPCBuilder,
  schema: Schema,
  dictionaries: ReadonlyMap<DataType, number>,
): number {
  const owner = arrowTransportSchemas.publish(schema);
  const ids: (number | undefined)[] = [];
  function dictionaryIds(type: DataType): void {
    if (type.typeId === Type.Dictionary) {
      ids.push(dictionaries.size === 0 ? type.id : dictionaries.get(type.dictionary));
      dictionaryIds(type.dictionary);
    } else if ('children' in type) {
      type.children.forEach((child) => dictionaryIds(child.type));
    }
  }
  schema.fields.forEach((field) => dictionaryIds(field.type));
  const key = ids.join(',');
  let layouts = prefixes.get(owner);
  let prefix = layouts?.get(key);
  if (prefix === undefined) {
    prefix = fieldPrefix(schema, dictionaries);
    if (layouts === undefined) {
      layouts = new Map();
      prefixes.set(owner, layouts);
    }
    if (layouts.size >= 4) {
      layouts.delete(layouts.keys().next().value!);
    }
    layouts.set(key, prefix);
  }
  if (builder.buf.length < prefix.bytes.length) {
    builder.buf = new Uint8Array(2 ** Math.ceil(Math.log2(prefix.bytes.length)));
  }
  builder.space = builder.buf.length - prefix.bytes.length;
  builder.buf.set(prefix.bytes, builder.space);
  builder.vtables = prefix.vtables.slice();
  builder.minalign = prefix.alignment;
  const metadata = schema.metadata == null ? 0 : encodeMetadata(builder, schema.metadata);
  return builder.addObject(4, (object) => {
    object.addInt16(0, Number(!littleEndian), 0);
    object.addOffset(1, prefix.bytes.length, 0);
    object.addOffset(2, metadata, 0);
  });
}

/** Capture the field vector and its referenced objects before the schema table. */
function fieldPrefix(schema: Schema, dictionaries: ReadonlyMap<DataType, number>): FieldPrefix {
  function type(value: DataType): DataType {
    if (value.typeId === Type.Dictionary) {
      return {
        ...value,
        id: dictionaries.get(value.dictionary)!,
        dictionary: type(value.dictionary),
      };
    }
    return 'children' in value
      ? ({ ...value, children: value.children.map(field) } as DataType)
      : value;
  }
  function field(value: Field): Field {
    return { ...value, type: type(value.type) };
  }
  const probe = new ArrowIPCBuilder(new MemorySink());
  const fields = dictionaries.size === 0 ? schema.fields : schema.fields.map(field);
  const root = encodeSchema(probe, { ...schema, fields, metadata: null });
  probe.finish(root);
  const entry = readObject(probe.buf, probe.space)(6, readOffset);
  const length = entry === null ? 0 : probe.buf.length - entry - readInt32(probe.buf, entry);
  return {
    bytes: probe.buf.slice(probe.buf.length - length),
    vtables: probe.vtables.filter((offset) => offset <= length),
    alignment: probe.minalign,
  };
}
