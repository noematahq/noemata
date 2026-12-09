import { MessageHeader, Version } from '@uwdata/flechette/src/constants.js';
import { ArrowTransportError } from './arrow_transport_error.ts';

/** The field nodes, buffer regions, and variadic buffer counts of one record batch. */
export interface ArrowBatchLayout {
  /** The length and null count of each field node, in pairs. */
  readonly nodes: readonly number[];
  /** The body offset and length of each buffer, in pairs. */
  readonly regions: readonly number[];
  /** The variadic buffer count of each view column. */
  readonly variadic: readonly number[];
}

/** The size of the continuation marker and the metadata length before each message. */
const PREFIX = 8;
/** Bytes of a field node or buffer region: two 64-bit integers. */
const STRUCT = 16;

const MESSAGE_VTABLE = 12;
const MESSAGE_TABLE = 20;
const DICTIONARY_VTABLE = 10;
const DICTIONARY_TABLE = 20;
const RECORD_VTABLE = 14;
const RECORD_TABLE = 24;

const align8 = (value: number) => (value + 7) & ~7;
/** The first position at or after `value` where a vector's elements, after its length, are 8-byte aligned. */
const vectorStart = (value: number) => align8(value + 4) - 4;

/**
 * Writes encapsulated Arrow IPC record-batch and dictionary-batch messages
 * into one reused buffer, one after another. Each message is a FlatBuffer
 * written front to back, with each vtable before its table and each object
 * after the offset that refers to it.
 */
export class ArrowMessageWriter {
  #bytes = new Uint8Array(1024);
  #view = new DataView(this.#bytes.buffer);
  #length = 0;

  /** Starts a new metadata sequence. */
  reset(): void {
    this.#length = 0;
  }

  /** The messages written since {@link reset}; valid until the next write or reset. */
  bytes(): Uint8Array {
    return this.#bytes.subarray(0, this.#length);
  }

  /** Appends a record-batch message. */
  recordBatch(layout: ArrowBatchLayout, bodyLength: number): void {
    this.#message(null, layout, bodyLength);
  }

  /** Appends a dictionary-batch message for dictionary `id`. */
  dictionaryBatch(
    id: number,
    isDelta: boolean,
    layout: ArrowBatchLayout,
    bodyLength: number,
  ): void {
    this.#message({ id, isDelta }, layout, bodyLength);
  }

  #message(
    dictionary: { id: number; isDelta: boolean } | null,
    layout: ArrowBatchLayout,
    bodyLength: number,
  ): void {
    const { nodes, regions, variadic } = layout;
    // Positions are relative to the FlatBuffer, which starts after the prefix.
    const messageVtable = 4;
    const messageTable = align8(messageVtable + MESSAGE_VTABLE);
    let end = messageTable + MESSAGE_TABLE;
    let dictionaryVtable = 0;
    let dictionaryTable = 0;
    if (dictionary !== null) {
      dictionaryVtable = end;
      dictionaryTable = align8(dictionaryVtable + DICTIONARY_VTABLE);
      end = dictionaryTable + DICTIONARY_TABLE;
    }
    const recordVtable = end;
    const recordTable = align8(recordVtable + RECORD_VTABLE);
    const nodeVector = vectorStart(recordTable + RECORD_TABLE);
    const regionVector = vectorStart(nodeVector + 4 + (nodes.length / 2) * STRUCT);
    const variadicVector = vectorStart(regionVector + 4 + (regions.length / 2) * STRUCT);
    end = variadicVector + 4 + variadic.length * 8;
    const metadataLength = align8(PREFIX + end) - PREFIX;

    const start = this.#length;
    const base = start + PREFIX;
    this.#reserve(start + PREFIX + metadataLength);
    this.#bytes.fill(0, start, start + PREFIX + metadataLength);
    const view = this.#view;
    view.setInt32(start, -1, true);
    view.setInt32(start + 4, metadataLength, true);
    view.setUint32(base, messageTable, true);

    // Message: version (field 0), header type (1), header (2), body length (3).
    this.#vtable(base + messageVtable, MESSAGE_TABLE, [16, 18, 4, 8]);
    view.setInt32(base + messageTable, messageTable - messageVtable, true);
    const header = dictionary === null ? recordTable : dictionaryTable;
    view.setUint32(base + messageTable + 4, header - (messageTable + 4), true);
    this.#int64(base + messageTable + 8, bodyLength);
    view.setInt16(base + messageTable + 16, Version.V5, true);
    view.setUint8(
      base + messageTable + 18,
      dictionary === null ? MessageHeader.RecordBatch : MessageHeader.DictionaryBatch,
    );

    if (dictionary !== null) {
      // DictionaryBatch: id (field 0), data (1), isDelta (2).
      this.#vtable(base + dictionaryVtable, DICTIONARY_TABLE, [8, 4, 16]);
      view.setInt32(base + dictionaryTable, dictionaryTable - dictionaryVtable, true);
      view.setUint32(base + dictionaryTable + 4, recordTable - (dictionaryTable + 4), true);
      this.#int64(base + dictionaryTable + 8, dictionary.id);
      view.setUint8(base + dictionaryTable + 16, dictionary.isDelta ? 1 : 0);
    }

    // RecordBatch: length (field 0), nodes (1), buffers (2), compression (3,
    // absent), variadic buffer counts (4).
    this.#vtable(base + recordVtable, RECORD_TABLE, [16, 4, 8, 0, 12]);
    view.setInt32(base + recordTable, recordTable - recordVtable, true);
    view.setUint32(base + recordTable + 4, nodeVector - (recordTable + 4), true);
    view.setUint32(base + recordTable + 8, regionVector - (recordTable + 8), true);
    view.setUint32(base + recordTable + 12, variadicVector - (recordTable + 12), true);
    this.#int64(base + recordTable + 16, nodes[0] ?? 0);
    this.#pairs(base + nodeVector, nodes);
    this.#pairs(base + regionVector, regions);
    view.setUint32(base + variadicVector, variadic.length, true);
    for (let index = 0; index < variadic.length; index++) {
      this.#int64(base + variadicVector + 4 + index * 8, variadic[index]!);
    }
    this.#length = start + PREFIX + metadataLength;
  }

  /** Writes a vtable at `at` for a table of `tableSize` bytes with the field offsets `fields`. */
  #vtable(at: number, tableSize: number, fields: readonly number[]): void {
    const view = this.#view;
    view.setUint16(at, 4 + fields.length * 2, true);
    view.setUint16(at + 2, tableSize, true);
    for (let index = 0; index < fields.length; index++) {
      view.setUint16(at + 4 + index * 2, fields[index]!, true);
    }
  }

  /** Writes a vector of 16-byte structs, each a pair of 64-bit integers from `values`. */
  #pairs(at: number, values: readonly number[]): void {
    this.#view.setUint32(at, values.length / 2, true);
    for (let index = 0; index < values.length; index++) {
      this.#int64(at + 4 + index * 8, values[index]!);
    }
  }

  #int64(at: number, value: number): void {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new ArrowTransportError(`Unsafe Arrow metadata integer ${value}`);
    }
    this.#view.setUint32(at, value >>> 0, true);
    this.#view.setUint32(at + 4, Math.floor(value / 4294967296), true);
  }

  #reserve(length: number): void {
    if (length <= this.#bytes.byteLength) {
      return;
    }
    let size = this.#bytes.byteLength * 2;
    while (size < length) {
      size *= 2;
    }
    const bytes = new Uint8Array(size);
    bytes.set(this.#bytes.subarray(0, this.#length));
    this.#bytes = bytes;
    this.#view = new DataView(bytes.buffer);
  }
}
