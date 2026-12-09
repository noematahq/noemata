import { ArenaReader, type ArenaReference, type SharedArenaHandle } from './arena_reader.ts';
import { BuddyAllocator, isBlockSize } from './buddy_allocator.ts';
import { SharedArenaError } from './shared_arena_errors.ts';

/** Arrow IPC aligns buffers to 64 bytes, so blocks start at multiples of 64. */
const MIN_BLOCK_BYTES_LOWER_BOUND = 64;

/** Sizes of a {@link SharedArena}. */
export interface SharedArenaOptions {
  /** Total bytes of all segments; a positive multiple of `segmentBytes`. */
  budgetBytes: number;
  /** Bytes per segment and the largest single allocation; a power of two of at most 1 GiB. */
  segmentBytes: number;
  /** Allocation granularity in bytes; a power of two of at least 64 and at most `segmentBytes`. */
  minBlockBytes: number;
  /**
   * The bytes that the budget covers and that the owning thread holds outside
   * the segments, such as the buffers of AST regions. The arena reads it at
   * each allocation and at each read of {@link SharedArena.freeBytes}, and its
   * blocks take at most the budget minus these bytes.
   */
  outsideBytes: () => number;
}

/** Counters of a {@link SharedArena}, read with {@link SharedArena.stats}. */
export interface SharedArenaStats {
  /** Total bytes of all segments. */
  budgetBytes: number;
  /** Bytes in live blocks, each rounded up to whole minimum blocks. */
  allocatedBytes: number;
  /** Sum of the byte counts requested for the live blocks in `allocatedBytes`. */
  requestedBytes: number;
  /** Highest value of `allocatedBytes` since the arena was created. */
  peakAllocatedBytes: number;
  /** Size of the largest block a single allocation can still receive. */
  largestFreeBytes: number;
  /**
   * Sum over segments of the highest end offset that the segment's allocator has
   * handed out since the arena was created: an upper bound on the arena bytes
   * that have ever been written.
   */
  touchedBytes: number;
  /** Blocks with an unreleased lease. */
  liveBlocks: number;
  /** Calls to `allocate` that returned `null` because the request was larger than one segment. */
  oversized: number;
  /**
   * Calls to `allocate` that returned `null` because no segment had a free
   * block that large, or because the block would take the live blocks and the
   * outside bytes past the budget.
   */
  exhausted: number;
  /** The bytes that the budget covers outside the segments (`SharedArenaOptions.outsideBytes`). */
  outsideBytes: number;
  /** The highest value of `outsideBytes` that an allocation or {@link SharedArena.stats} read. */
  peakOutsideBytes: number;
}

/** One block and the number of unreleased leases on it. */
class ArenaBlock {
  /** The block; {@link ArenaLease.shrink} replaces it with a shorter one. */
  reference: ArenaReference;
  refs = 1;

  constructor(reference: ArenaReference) {
    this.reference = reference;
  }
}

let newLease: (arena: SharedArena, block: ArenaBlock) => ArenaLease;
let dropBlock: (arena: SharedArena, block: ArenaBlock) => void;
let shrinkBlock: (arena: SharedArena, block: ArenaBlock, bytes: number) => void;

/**
 * A fixed set of `SharedArrayBuffer` segments with a buddy allocator per
 * segment, owned by one thread (the main thread). Other threads receive
 * {@link handle} once and read blocks through {@link ArenaReader}. Only the
 * owning thread allocates and frees, so a terminated worker cannot leave an
 * allocator half-updated.
 *
 * Each allocation returns an {@link ArenaLease}. The arena frees a block when
 * every lease on it is released. `allocate` returns `null` when no block is
 * large enough, or when the block, the live blocks and the bytes that the
 * budget covers outside the segments (`SharedArenaOptions.outsideBytes`)
 * would exceed the budget; callers then use ordinary memory.
 */
export class SharedArena {
  /** The arena memory to send to other threads. */
  readonly handle: SharedArenaHandle;
  /** A reader over {@link handle} for the owning thread. */
  readonly reader: ArenaReader;
  readonly #allocators: BuddyAllocator[];
  readonly #outsideBytes: () => number;
  #peakOutside = 0;
  #allocated = 0;
  #requested = 0;
  #peak = 0;
  #live = 0;
  #oversized = 0;
  #exhausted = 0;

  static {
    dropBlock = (arena, block) => arena.#drop(block);
    shrinkBlock = (arena, block, bytes) => arena.#shrink(block, bytes);
  }

  /** Throws {@link SharedArenaError} when the sizes in `options` are invalid. */
  constructor(options: SharedArenaOptions) {
    const { budgetBytes, segmentBytes, minBlockBytes } = options;
    this.#outsideBytes = options.outsideBytes;
    if (!isBlockSize(segmentBytes)) {
      throw new SharedArenaError(
        `segmentBytes must be a power of two of at most 1 GiB, got ${segmentBytes}`,
      );
    }
    if (
      !isBlockSize(minBlockBytes) ||
      minBlockBytes < MIN_BLOCK_BYTES_LOWER_BOUND ||
      minBlockBytes > segmentBytes
    ) {
      throw new SharedArenaError(
        `minBlockBytes must be a power of two between ${MIN_BLOCK_BYTES_LOWER_BOUND} and segmentBytes, got ${minBlockBytes}`,
      );
    }
    if (
      !Number.isSafeInteger(budgetBytes) ||
      budgetBytes <= 0 ||
      budgetBytes % segmentBytes !== 0
    ) {
      throw new SharedArenaError(
        `budgetBytes must be a positive multiple of segmentBytes, got ${budgetBytes}`,
      );
    }
    const count = budgetBytes / segmentBytes;
    this.#allocators = Array.from(
      { length: count },
      () => new BuddyAllocator(segmentBytes, minBlockBytes),
    );
    this.handle = Object.freeze({
      segments: Object.freeze(
        Array.from({ length: count }, () => new SharedArrayBuffer(segmentBytes)),
      ),
      generations: new SharedArrayBuffer((budgetBytes / minBlockBytes) * 4),
      segmentBytes,
      minBlockBytes,
    });
    this.reader = new ArenaReader(this.handle);
  }

  /** Total bytes of all segments. */
  get budgetBytes(): number {
    return this.#allocators.length * this.handle.segmentBytes;
  }

  /**
   * The bytes that blocks can take together: the budget minus the bytes that
   * it covers outside the segments. Negative while the outside bytes exceed
   * the budget.
   */
  get blockBudgetBytes(): number {
    return this.budgetBytes - this.#outside();
  }

  /**
   * The bytes that new blocks can still take: the budget minus the live
   * blocks (`allocatedBytes` of {@link stats}) and the bytes that the budget
   * covers outside the segments. Negative while the outside bytes grew past
   * the room that the live blocks left; no allocation succeeds until enough
   * blocks are released.
   */
  get freeBytes(): number {
    return this.budgetBytes - this.#allocated - this.#outside();
  }

  /**
   * Bytes of the aligned free block that an allocation of `bytes` needs:
   * `bytes` in minimum blocks, rounded up to a power of two.
   */
  blockBytes(bytes: number): number {
    const blocks = Math.max(1, Math.ceil(bytes / this.handle.minBlockBytes));
    return this.handle.minBlockBytes * 2 ** Math.ceil(Math.log2(blocks));
  }

  /** A lease on a block of at least `bytes`, or `null` when no segment has a free block that large. */
  allocate(bytes: number): ArenaLease | null {
    const block = this.#allocate(bytes);
    return block === null ? null : newLease(this, block);
  }

  /** The arena's counters. Allocates the returned object and reads one word per block order of each segment. */
  stats(): SharedArenaStats {
    let largestFreeBytes = 0;
    let touchedBytes = 0;
    for (const allocator of this.#allocators) {
      largestFreeBytes = Math.max(largestFreeBytes, allocator.largestFreeBytes);
      touchedBytes += allocator.touchedBytes;
    }
    return {
      budgetBytes: this.budgetBytes,
      allocatedBytes: this.#allocated,
      requestedBytes: this.#requested,
      peakAllocatedBytes: this.#peak,
      largestFreeBytes,
      touchedBytes,
      liveBlocks: this.#live,
      oversized: this.#oversized,
      exhausted: this.#exhausted,
      outsideBytes: this.#outside(),
      peakOutsideBytes: this.#peakOutside,
    };
  }

  /** Reads the outside bytes and records their peak. */
  #outside(): number {
    const bytes = this.#outsideBytes();
    if (bytes > this.#peakOutside) {
      this.#peakOutside = bytes;
    }
    return bytes;
  }

  #allocate(bytes: number): ArenaBlock | null {
    if (bytes > this.handle.segmentBytes) {
      this.#oversized++;
      return null;
    }
    const footprint = this.#allocators[0]!.footprint(bytes);
    if (this.#allocated + footprint + this.#outside() > this.budgetBytes) {
      this.#exhausted++;
      return null;
    }
    for (let segment = 0; segment < this.#allocators.length; segment++) {
      const allocator = this.#allocators[segment]!;
      const offset = allocator.allocate(bytes);
      if (offset >= 0) {
        this.#allocated += footprint;
        this.#requested += bytes;
        this.#live++;
        this.#peak = Math.max(this.#peak, this.#allocated);
        return new ArenaBlock({
          segment,
          offset,
          length: bytes,
          generation: this.reader.generation(segment, offset),
        });
      }
    }
    this.#exhausted++;
    return null;
  }

  #drop(block: ArenaBlock): void {
    if (--block.refs > 0) {
      return;
    }
    this.#live--;
    const { segment, offset, length } = block.reference;
    // Advance the generation before the block can be allocated again.
    Atomics.add(this.reader.generations, this.reader.blockIndex(segment, offset), 1);
    this.#allocated -= this.#allocators[segment]!.free(offset);
    this.#requested -= length;
  }

  #shrink(block: ArenaBlock, bytes: number): void {
    const { reference } = block;
    if (bytes > reference.length) {
      throw new SharedArenaError(
        `Cannot shrink an arena block of ${reference.length} bytes to ${bytes} bytes`,
      );
    }
    this.#allocated -= this.#allocators[reference.segment]!.shrink(reference.offset, bytes);
    this.#requested -= reference.length - bytes;
    block.reference = { ...reference, length: bytes };
  }
}

/**
 * One owner's claim on an arena block. Release each lease once its owner is
 * done with the block; repeated releases are ignored. Views from {@link bytes}
 * must not outlive the lease: once the last lease is released the block can
 * be reused, and JavaScript cannot revoke a typed array.
 */
export class ArenaLease {
  readonly #arena: SharedArena;
  #block: ArenaBlock | null;

  static {
    newLease = (arena, block) => new ArenaLease(arena, block);
  }

  private constructor(arena: SharedArena, block: ArenaBlock) {
    this.#arena = arena;
    this.#block = block;
  }

  /** The leased block. Throws {@link SharedArenaError} after release. */
  get reference(): ArenaReference {
    return this.#live().reference;
  }

  /** A view of the leased bytes. Throws {@link SharedArenaError} after release. */
  bytes(): Uint8Array<SharedArrayBuffer> {
    return this.#arena.reader.bytes(this.#live().reference);
  }

  /**
   * Shrinks the block to `bytes`, rounded up to whole minimum blocks, and
   * frees the rest. Every lease on the block reads the shorter
   * {@link reference}, so call it only when no holder reads beyond `bytes`.
   * Throws {@link SharedArenaError} after release and when `bytes` is larger
   * than the block.
   */
  shrink(bytes: number): void {
    shrinkBlock(this.#arena, this.#live(), bytes);
  }

  /** A second lease on the same block, for an owner with an independent lifetime. */
  retain(): ArenaLease {
    const block = this.#live();
    block.refs++;
    return new ArenaLease(this.#arena, block);
  }

  /** Releases this lease's claim on the block. Repeated calls are ignored. */
  release(): void {
    const block = this.#block;
    if (block === null) {
      return;
    }
    this.#block = null;
    dropBlock(this.#arena, block);
  }

  /** Calls {@link release}. */
  [Symbol.dispose](): void {
    this.release();
  }

  #live(): ArenaBlock {
    if (this.#block === null) {
      throw new SharedArenaError('Arena lease was released');
    }
    return this.#block;
  }
}
