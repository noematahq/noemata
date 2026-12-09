import type { Schema, Table as ArrowTable } from '@uwdata/flechette';
import {
  describeArrowBuffers,
  restoreArrowBuffers,
  type ArrowBufferTable,
} from './arrow_buffers.ts';
import { restoreArrowSchema } from './arrow_schema_descriptor.ts';
import {
  arrowTablePacket,
  arrowPacketByteLength,
  shareArrowPacket,
  sharedArrowPacket,
} from './arrow_transport.ts';
import { arrowTransportSchemas } from './arrow_transport_schema.ts';
import { readArrowMessages, readArrowMetadata } from './arrow_metadata_reader.ts';
import { arenaBodyStart } from './arrow_metadata_writer.ts';
import type { ArrowArenaTable, ArrowTablePacket } from './arrow_transport_types.ts';
import type { ArenaPublication } from './arena_publications.ts';

/** Keep schema and row counts available before constructing column readers. */
export class DeferredArrow {
  readonly schema: Schema;
  readonly names: string[];
  readonly numRows: number;
  /** Retained IPC for a database result; null for a worker result. */
  readonly ipc: Uint8Array<ArrayBuffer> | null;
  readonly #load: () => ArrowTable;
  #value: ArrowTable | null = null;
  #buffers: ArrowBufferTable | null = null;
  #packet: ArrowTablePacket | null = null;
  /** Bytes of the arena packet copy or view the columns read; `null` for other sources. */
  #arenaBytes: number | null = null;
  /**
   * This storage's input publication in an `ArenaPublications`, shared by every
   * table over this storage; `null` until a table over it is first published.
   */
  arenaPublication: ArenaPublication | null = null;

  constructor(options: {
    schema: Schema;
    numRows: number;
    ipc: Uint8Array<ArrayBuffer> | null;
    load: () => ArrowTable;
  }) {
    this.schema = options.schema;
    this.names = options.schema.fields.map((field) => field.name);
    this.numRows = options.numRows;
    this.ipc = options.ipc;
    this.#load = options.load;
  }

  /** IPC bytes kept beside the table already decoded from them. */
  static decoded(arrow: ArrowTable, ipc: Uint8Array<ArrayBuffer>): DeferredArrow {
    const deferred = new DeferredArrow({
      schema: arrow.schema,
      numRows: arrow.numRows,
      ipc,
      load: () => arrow,
    });
    deferred.#value = arrow;
    return deferred;
  }

  get arrow(): ArrowTable {
    return (this.#value ??= this.#load());
  }

  /** Forward a received descriptor without constructing or decoding columns. */
  get buffers(): ArrowBufferTable {
    return (this.#buffers ??= describeArrowBuffers(this.arrow));
  }

  packet(shared: boolean): ArrowTablePacket {
    if (shared) {
      return (this.#packet =
        this.#packet === null
          ? arrowTablePacket(this.arrow, true)
          : shareArrowPacket(this.#packet));
    }
    return this.#packet !== null && sharedArrowPacket(this.#packet)
      ? this.#packet
      : arrowTablePacket(this.arrow, false);
  }

  bufferByteLength(): number {
    return (
      this.ipc?.byteLength ??
      this.#arenaBytes ??
      (this.#packet === null
        ? arrowPacketByteLength({ descriptors: this.buffers })
        : arrowPacketByteLength(this.#packet))
    );
  }

  static fromPacket(packet: ArrowTablePacket): DeferredArrow {
    if ('descriptors' in packet) {
      return DeferredArrow.fromBuffers(packet.descriptors);
    }
    const data = packet.arrow;
    const schema = arrowTransportSchemas.receive(data.schema, data.schema_metadata);
    const deferred = new DeferredArrow({
      schema,
      numRows: data.num_rows,
      ipc: null,
      load: () => readArrowMetadata(data, schema),
    });
    deferred.#packet = packet;
    return deferred;
  }

  /**
   * Readers over `bytes`, the block of `table`: an arena view in a worker,
   * valid only while the block is pinned, or an ordinary copy of the block.
   */
  static fromArenaBytes(table: ArrowArenaTable, bytes: Uint8Array): DeferredArrow {
    const schema = arrowTransportSchemas.receive(table.schema, table.schema_metadata);
    const deferred = new DeferredArrow({
      schema,
      numRows: table.num_rows,
      ipc: null,
      load: () =>
        readArrowMessages(
          bytes.subarray(0, table.metadata_length),
          [bytes.subarray(arenaBodyStart(table.metadata_length))],
          table.num_rows,
          schema,
        ),
    });
    deferred.#arenaBytes = bytes.byteLength;
    return deferred;
  }

  static fromBuffers(buffers: ArrowBufferTable): DeferredArrow {
    const schema = restoreArrowSchema(buffers.schema);
    const deferred = new DeferredArrow({
      schema,
      numRows: buffers.num_rows,
      ipc: null,
      load: () => restoreArrowBuffers(buffers, schema),
    });
    deferred.#buffers = buffers;
    deferred.#packet = { descriptors: buffers };
    return deferred;
  }
}
