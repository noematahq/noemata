import type { Batch, Column, Table, TypedArray } from '@uwdata/flechette';
import { canShareMemory } from '@noemata/std/shared_memory.ts';
import { ArrowBodySpans, type PackedBuffer } from './arrow_body_spans.ts';

/** Physical buffers exposed by Flechette's specialized batches. */
export interface ArrowStorageBatch extends Batch<unknown> {
  dictionary?: Column<unknown>;
  typeIds?: Int8Array;
  data?: Uint8Array[];
}

export type ArrowColumnStorage = ReadonlyMap<ArrayBufferLike, PackedBuffer>;
const emptyStorage: ArrowColumnStorage = new Map();
const sharedColumns = new WeakMap<Column<unknown>, ArrowColumnStorage>();

export function isSharedArrowBuffer(buffer: ArrayBufferLike): boolean {
  return typeof SharedArrayBuffer !== 'undefined' && buffer instanceof SharedArrayBuffer;
}

/** Whether this realm can publish shared column storage. */
export function canShareArrowBuffers(): boolean {
  return canShareMemory();
}

/** Allocate `size` bytes of independently owned storage, using shared memory when available. */
export function allocateArrowBytes(size: number, shared: boolean): ArrayBufferLike {
  return shared && canShareArrowBuffers() ? new SharedArrayBuffer(size) : new ArrayBuffer(size);
}

/** Copy bytes into independently owned storage, using shared memory when available. */
export function ownArrowBytes(bytes: Uint8Array, shared: boolean): ArrayBufferLike {
  const buffer = allocateArrowBytes(bytes.byteLength, shared);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

/**
 * Calls `visit` with every buffer view of every column of `table`, including
 * dictionary columns, and the top-level or dictionary column that holds the
 * view. Each column is visited once; `enter(column)` returning `false` skips
 * it. Views may be empty.
 */
export function visitArrowColumnViews(
  table: Table,
  visit: (view: TypedArray, column: Column<unknown>) => void,
  enter: (column: Column<unknown>) => boolean = () => true,
): void {
  const seen = new Set<Column<unknown>>();
  function column(value: Column<unknown>): void {
    if (seen.has(value) || !enter(value)) {
      return;
    }
    seen.add(value);
    function view(data: TypedArray | undefined): void {
      if (data !== undefined) {
        visit(data, value);
      }
    }
    function batch(data: ArrowStorageBatch): void {
      view(data.validity);
      view(data.values);
      view(data.offsets);
      view(data.sizes);
      view(data.typeIds);
      data.data?.forEach(view);
      data.children?.forEach(batch);
      if (data.dictionary !== undefined) {
        column(data.dictionary);
      }
    }
    value.data.forEach(batch);
  }
  table.children.forEach(column);
}

/**
 * Publish only new columns: another slice of a source allocation may be filled
 * later. Views of shared buffers stay in place unless `packShared` is set; a
 * packing with `packShared` neither reads nor fills the cache of published
 * columns.
 */
export function packArrowColumnStorage(
  table: Table,
  shared: boolean,
  packShared = false,
): (column: Column<unknown>) => ArrowColumnStorage {
  const cached = shared && !packShared;
  const spans = new ArrowBodySpans();
  const columns = new Map<Column<unknown>, Set<ArrayBufferLike>>();
  visitArrowColumnViews(
    table,
    (value, owner) => {
      if (!packShared && !(value.buffer instanceof ArrayBuffer)) {
        return;
      }
      const buffer = value.buffer;
      let buffers = columns.get(owner);
      if (buffers === undefined) {
        buffers = new Set();
        columns.set(owner, buffers);
      }
      buffers.add(buffer);
      spans.add(value);
    },
    (owner) => {
      if (cached && sharedColumns.has(owner)) {
        return false;
      }
      columns.set(owner, new Set());
      return true;
    },
  );
  const packed = spans.packInto((bytes) => allocateArrowBytes(bytes, shared));
  if (packed.size === 0) {
    if (!cached) {
      return () => emptyStorage;
    }
    for (const owner of columns.keys()) {
      sharedColumns.set(owner, emptyStorage);
    }
    return (owner) => sharedColumns.get(owner)!;
  }
  if (!cached) {
    return () => packed;
  }
  for (const [owner, buffers] of columns) {
    const storage = new Map<ArrayBufferLike, PackedBuffer>();
    for (const source of buffers) {
      storage.set(source, packed.get(source)!);
    }
    sharedColumns.set(owner, storage);
  }
  return (owner) => sharedColumns.get(owner)!;
}
