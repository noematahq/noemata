import { ASTRegion } from '../ast_region.ts';
import { AST_CHUNK_SHIFT } from '../ast_words.ts';

/**
 * A region as a realm that cannot share memory creates it: its chunks are
 * `ArrayBuffer`s. The realm's `SharedArrayBuffer` is absent while the region
 * is created.
 */
export function createPlainRegion(kept: boolean): ASTRegion {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'SharedArrayBuffer');
  if (descriptor === undefined) {
    return ASTRegion.create(kept);
  }
  Reflect.deleteProperty(globalThis, 'SharedArrayBuffer');
  try {
    return ASTRegion.create(kept);
  } finally {
    Object.defineProperty(globalThis, 'SharedArrayBuffer', descriptor);
  }
}

/** A region of `SharedArrayBuffer` chunks when `shared`, and of `ArrayBuffer` chunks otherwise. */
export function createRegionOf(shared: boolean, kept: boolean): ASTRegion {
  return shared ? ASTRegion.create(kept) : createPlainRegion(kept);
}

/** The buffer of each chunk of `region`, by chunk index; a chunk that takes several indexes appears once. */
export function regionBuffers(region: ASTRegion): ArrayBufferLike[] {
  const buffers: ArrayBufferLike[] = [];
  for (let index = 0; index < region.indexCount; index++) {
    const chunk = region.chunkAt(index << AST_CHUNK_SHIFT);
    if (chunk.index === index) {
      buffers.push(chunk.buffer);
    }
  }
  return buffers;
}

/**
 * The view that another holder has of region `id` with the chunk buffers
 * `buffers`, shared with the owner or copied from it. The view is shared
 * when none of the buffers is an `ArrayBuffer`.
 */
export function adoptRegion(
  id: number,
  kept: boolean,
  buffers: readonly ArrayBufferLike[],
): ASTRegion {
  const shared = buffers.every((buffer) => !(buffer instanceof ArrayBuffer));
  const region = ASTRegion.adoptEmpty(id, shared, kept);
  for (const buffer of buffers) {
    region.adoptChunk(buffer);
  }
  return region;
}
