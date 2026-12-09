import {
  Endianness,
  Type,
  Version,
  type DataType,
  type Field,
  type Schema,
} from '@uwdata/flechette';
import { encodeIPC } from '@uwdata/flechette/src/encode/encode-ipc.js';
import { decodeIPC } from '@uwdata/flechette/src/decode/decode-ipc.js';
import { MemorySink } from '@uwdata/flechette/src/encode/sink.js';
import { LRUCache } from 'lru-cache';
import { KeyText } from '@noemata/sql/key_text.ts';
import { noInstanceKeys, writeDataKeyString } from '@noemata/sql/data_key.ts';
import { describeArrowType } from './arrow_schema_descriptor.ts';
import { ArrowTransportError } from './arrow_transport_error.ts';
import { ownArrowBytes } from './arrow_transport_storage.ts';
import { sameArrowSchemaLayout } from './arrow_schema_layout.ts';

export interface ArrowSchemaHandle {
  readonly schema_id: string;
  readonly buffer: ArrayBufferLike;
}

/** Immutable schema structure; changing table metadata travels with each packet. */
export class ArrowTransportSchema {
  readonly schema: Schema;
  readonly handle: ArrowSchemaHandle;

  constructor(schema: Schema, handle: ArrowSchemaHandle) {
    this.schema = schema;
    this.handle = Object.freeze(handle);
  }
}

const typeKeys = new WeakMap<DataType, string>();
const fieldKeys = new WeakMap<Field, string>();
const writer = new KeyText();

function key(kind: string, value: unknown): string {
  return writer.hashPayload(kind, writeArrowKey, value);
}

function writeArrowKey(text: KeyText, value: unknown): void {
  writeDataKeyString(text, value, noInstanceKeys);
}

function typeKey(type: DataType): string {
  let result = typeKeys.get(type);
  if (result !== undefined) {
    return result;
  }
  if (type.typeId === Type.Dictionary) {
    result = key('arrow-layout-type-v1', {
      type_id: type.typeId,
      ordered: type.ordered,
      indices: typeKey(type.indices),
      dictionary: typeKey(type.dictionary),
    });
  } else {
    const descriptor = describeArrowType(type);
    if ('children' in type && 'children' in descriptor) {
      const { children: _children, ...properties } = descriptor;
      result = key('arrow-layout-type-v1', {
        ...properties,
        children: type.children.map(fieldKey),
      });
    } else {
      result = key('arrow-layout-type-v1', descriptor);
    }
  }
  typeKeys.set(type, result);
  return result;
}

function fieldKey(field: Field): string {
  let result = fieldKeys.get(field);
  if (result === undefined) {
    result = key('arrow-layout-field-v1', {
      name: field.name,
      type: typeKey(field.type),
      nullable: field.nullable,
      metadata: field.metadata,
    });
    fieldKeys.set(field, result);
  }
  return result;
}

function normalizedSchema(original: Schema): Schema {
  let dictionaryID = 0;
  function normalizeType(type: DataType): DataType {
    if (type.typeId === Type.Dictionary) {
      return { ...type, id: dictionaryID++, dictionary: normalizeType(type.dictionary) };
    }
    return 'children' in type
      ? ({ ...type, children: type.children.map(field) } as DataType)
      : type;
  }
  function field(value: Field): Field {
    return { ...value, type: normalizeType(value.type) };
  }
  return { ...original, metadata: null, fields: original.fields.map(field) };
}

/**
 * Reuses encoded schemas through a bounded structural cache and an identity
 * lookup on field lists. Schema-level metadata travels with each packet, so
 * schemas with the same field list can share an encoded schema.
 */
export class ArrowTransportSchemas {
  readonly #owners = new WeakMap<readonly Field[], ArrowTransportSchema>();
  readonly #layouts = new WeakMap<object, readonly ArrowTransportSchema[]>();
  readonly #records: LRUCache<string, ArrowTransportSchema>;

  constructor(options = { max: 256, maxBytes: 8 * 1024 * 1024 }) {
    this.#records = new LRUCache({ max: options.max, maxSize: options.maxBytes });
  }

  /** Reuse an owner's encoded layouts when a producer creates fresh schema objects. */
  claim(schema: Schema, owner: object): void {
    if (this.#owned(schema) !== undefined) {
      return;
    }
    const layouts = this.#layouts.get(owner) ?? [];
    const kept = layouts.find((entry) => sameArrowSchemaLayout(entry.schema, schema));
    if (kept !== undefined) {
      this.#owners.set(schema.fields, kept);
      return;
    }
    const record = this.publish(schema);
    this.#layouts.set(owner, [record, ...layouts].slice(0, 4));
  }

  publish(schema: Schema): ArrowTransportSchema {
    let record = this.#owned(schema);
    if (record !== undefined) {
      return record;
    }
    const id = key('arrow-layout-schema-v1', {
      version: schema.version ?? Version.V5,
      endianness: schema.endianness ?? Endianness.Little,
      fields: schema.fields.map(fieldKey),
    });
    record = this.#records.get(id);
    if (record === undefined) {
      const normalized = normalizedSchema(schema);
      const sink = new MemorySink();
      encodeIPC({ schema: normalized }, { sink });
      record = new ArrowTransportSchema(normalized, {
        schema_id: id,
        buffer: ownArrowBytes(sink.finish()!, true),
      });
      this.#records.set(id, record, { size: record.handle.buffer.byteLength });
      this.#owners.set(normalized.fields, record);
    }
    this.#owners.set(schema.fields, record);
    return record;
  }

  /** The schema of a received handle; it is the record's own schema when `metadata` is null. */
  receive(handle: ArrowSchemaHandle, metadata: Schema['metadata']): Schema {
    let record = this.#records.get(handle.schema_id);
    if (record === undefined) {
      const schema = decodeIPC(new Uint8Array(handle.buffer)).schema;
      if (schema === undefined) {
        throw new ArrowTransportError('Arrow schema handle contains no schema');
      }
      record = new ArrowTransportSchema(schema, handle);
      this.#records.set(handle.schema_id, record, { size: handle.buffer.byteLength });
      this.#owners.set(schema.fields, record);
    }
    return metadata === record.schema.metadata ? record.schema : { ...record.schema, metadata };
  }

  /** The record published for this field list with the same version and byte order. */
  #owned(schema: Schema): ArrowTransportSchema | undefined {
    const record = this.#owners.get(schema.fields);
    return record !== undefined &&
      (record.schema.version ?? Version.V5) === (schema.version ?? Version.V5) &&
      (record.schema.endianness ?? Endianness.Little) === (schema.endianness ?? Endianness.Little)
      ? record
      : undefined;
  }
}

export const arrowTransportSchemas = new ArrowTransportSchemas();
