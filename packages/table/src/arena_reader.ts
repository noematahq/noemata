import { ArenaStaleReadError, SharedArenaError } from './shared_arena_errors.ts';

/**
 * The memory of a shared arena, sent to each thread once. It holds fixed
 * segments and one generation counter per minimum block, indexed across
 * segments in order.
 */
export interface SharedArenaHandle {
  /** The arena's segments, each `segmentBytes` long. */
  readonly segments: readonly SharedArrayBuffer[];
  /** One 32-bit generation per minimum block of every segment. */
  readonly generations: SharedArrayBuffer;
  /** Bytes per segment. */
  readonly segmentBytes: number;
  /** Allocation granularity in bytes. */
  readonly minBlockBytes: number;
}

/**
 * A block in a shared arena. Freeing the block advances the generation of its
 * first minimum block, so a reference to a freed block no longer matches.
 */
export interface ArenaReference {
  /** Index of the segment in {@link SharedArenaHandle.segments}. */
  readonly segment: number;
  /** Byte offset of the block in its segment. */
  readonly offset: number;
  /** Bytes the block's owner requested. */
  readonly length: number;
  /** Generation of the block's first minimum block when the block was allocated. */
  readonly generation: number;
}

/**
 * Reads arena blocks on any thread. Views cover segment memory directly and
 * stay readable after their blocks are freed. {@link validate} detects when
 * a reference's block was freed and reused.
 */
export class ArenaReader {
  /** The arena memory this reader reads. */
  readonly handle: SharedArenaHandle;
  /** View of {@link SharedArenaHandle.generations}; access it only through `Atomics`. */
  readonly generations: Int32Array<SharedArrayBuffer>;
  readonly #blocksPerSegment: number;
  readonly #shift: number;

  constructor(handle: SharedArenaHandle) {
    this.handle = handle;
    this.generations = new Int32Array(handle.generations);
    this.#shift = Math.log2(handle.minBlockBytes);
    this.#blocksPerSegment = handle.segmentBytes >>> this.#shift;
  }

  /** Index of the minimum block at `offset` in `segment`, across all segments. */
  blockIndex(segment: number, offset: number): number {
    return segment * this.#blocksPerSegment + (offset >>> this.#shift);
  }

  /** The current generation of the block that starts at `offset` in `segment`. */
  generation(segment: number, offset: number): number {
    return Atomics.load(this.generations, this.blockIndex(segment, offset));
  }

  /**
   * A view of the bytes of `reference`. Throws {@link SharedArenaError} when the
   * reference is outside its segment and {@link ArenaStaleReadError} when its
   * block was freed.
   */
  bytes(reference: ArenaReference): Uint8Array<SharedArrayBuffer> {
    const segment = this.handle.segments[reference.segment];
    // A zero-byte block at the segment end has no generation counter.
    if (
      segment === undefined ||
      reference.offset >= segment.byteLength ||
      reference.offset + reference.length > segment.byteLength
    ) {
      throw new SharedArenaError('Arena reference is outside its segment');
    }
    this.validate(reference);
    return new Uint8Array(segment, reference.offset, reference.length);
  }

  /**
   * Throws {@link ArenaStaleReadError} when the block of `reference` was freed.
   * Validate each input after reading it to detect a free during the read.
   */
  validate(reference: ArenaReference): void {
    if (this.generation(reference.segment, reference.offset) !== reference.generation) {
      throw new ArenaStaleReadError(
        `Arena block ${reference.segment}:${reference.offset} was freed before the read finished`,
      );
    }
  }
}
