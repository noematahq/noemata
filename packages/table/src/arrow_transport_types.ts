import type { Schema } from '@uwdata/flechette';
import type { ArrowBufferTable } from './arrow_buffers.ts';
import type { ArrowSchemaHandle } from './arrow_transport_schema.ts';
import type { ArenaReference } from './arena_reader.ts';

/** Arrow Flatbuffers metadata addresses a virtual concatenation of immutable buffer handles. */
export interface ArrowMetadataTable {
  readonly schema: ArrowSchemaHandle;
  readonly schema_metadata: Schema['metadata'];
  readonly metadata: ArrayBufferLike;
  readonly buffers: readonly ArrayBufferLike[];
  readonly num_rows: number;
}

/** Unaligned column batches retain their independent boundaries in descriptors. */
export type ArrowTablePacket = { arrow: ArrowMetadataTable } | { descriptors: ArrowBufferTable };

/**
 * A table whose metadata and column bodies are in one arena block: the
 * metadata at the start, and the bodies from the next 8-byte boundary.
 */
export interface ArrowArenaTable {
  readonly schema: ArrowSchemaHandle;
  readonly schema_metadata: Schema['metadata'];
  readonly block: ArenaReference;
  /** Bytes of metadata at the start of the block. */
  readonly metadata_length: number;
  readonly num_rows: number;
}

/**
 * A transport packet in arena memory. It is not an {@link ArrowTablePacket}
 * variant because reading it needs the arena's `ArenaReader`.
 */
export interface ArrowArenaPacket {
  readonly arena: ArrowArenaTable;
}

/**
 * An Arrow IPC stream in one arena block, as the table it was decoded from
 * holds it. The receiver decodes the stream from the block.
 */
export interface ArrowArenaIPC {
  readonly block: ArenaReference;
}

/** A published input table in arena memory, in the transport layout or as Arrow IPC. */
export type ArrowArenaInput = ArrowArenaPacket | { readonly ipc: ArrowArenaIPC };

/** Returns the arena block that holds `packet`. */
export function arenaInputBlock(packet: ArrowArenaInput): ArenaReference {
  return 'ipc' in packet ? packet.ipc.block : packet.arena.block;
}
