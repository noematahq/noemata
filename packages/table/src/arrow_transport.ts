import type { Table } from '@uwdata/flechette';
import { arrowBufferByteLength, transferableArrowBuffers } from './arrow_buffers.ts';
import { encodeArrowTable } from './arrow_metadata_writer.ts';
import { isSharedArrowBuffer, ownArrowBytes } from './arrow_transport_storage.ts';
import type { ArrowTablePacket } from './arrow_transport_types.ts';

const published = new WeakMap<Table, ArrowTablePacket>();

/** Publish an immutable source table once; owned output packets always receive fresh storage. */
export function arrowTablePacket(table: Table, shared: boolean): ArrowTablePacket {
  if (!shared) {
    return encodeArrowTable(table, false);
  }
  let packet = published.get(table);
  if (packet === undefined) {
    packet = encodeArrowTable(table, true);
    published.set(table, packet);
  }
  return packet;
}

export function sharedArrowPacket(packet: ArrowTablePacket): boolean {
  return (
    'arrow' in packet &&
    isSharedArrowBuffer(packet.arrow.metadata) &&
    packet.arrow.buffers.every(isSharedArrowBuffer)
  );
}

/** Publish received storage without constructing column readers. */
export function shareArrowPacket(packet: ArrowTablePacket): ArrowTablePacket {
  if ('descriptors' in packet || sharedArrowPacket(packet)) {
    return packet;
  }
  const share = (buffer: ArrayBufferLike) =>
    isSharedArrowBuffer(buffer) ? buffer : ownArrowBytes(new Uint8Array(buffer), true);
  return {
    arrow: {
      ...packet.arrow,
      metadata: share(packet.arrow.metadata),
      buffers: packet.arrow.buffers.map(share),
    },
  };
}

/** Schema handles are retained by caches and must never be detached. */
export function transferableArrowPacket(packet: ArrowTablePacket): ArrayBuffer[] {
  if ('descriptors' in packet) {
    return transferableArrowBuffers(packet.descriptors);
  }
  if (sharedArrowPacket(packet)) {
    return [];
  }
  return [...new Set([packet.arrow.metadata, ...packet.arrow.buffers])].filter(
    (buffer): buffer is ArrayBuffer => buffer instanceof ArrayBuffer,
  );
}

export function arrowPacketByteLength(packet: ArrowTablePacket): number {
  if ('descriptors' in packet) {
    return arrowBufferByteLength(packet.descriptors);
  }
  let bytes = 0;
  for (const buffer of new Set([
    packet.arrow.schema.buffer,
    packet.arrow.metadata,
    ...packet.arrow.buffers,
  ])) {
    bytes += buffer.byteLength;
  }
  return bytes;
}
