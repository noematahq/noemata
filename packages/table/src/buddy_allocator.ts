import { SharedArenaError } from './shared_arena_errors.ts';

/** Integers per block order in `BuddyAllocator`'s order fields, and the offset of each field among them. */
const ORDER_FIELDS = 4;
const MAP = 0;
const SUMMARY = 1;
const HINT = 2;
const COUNT = 3;

/**
 * Binary buddy allocator over the byte range `[0, size)`. It stores free
 * blocks and allocation lengths in its own arrays and never writes into the
 * managed range, so free memory that was never allocated stays untouched and
 * is not resident.
 *
 * An allocation takes the lowest-addressed free block of the smallest block
 * order that fits. Live blocks therefore stay near the start of the range, and
 * the bytes that callers have written stay close to the peak live set.
 *
 * One thread owns each instance; it has no synchronization.
 */
export class BuddyAllocator {
  /** Bytes in the managed range. */
  readonly size: number;
  /** Allocation granularity in bytes. */
  readonly minBlockBytes: number;
  readonly #maxOrder: number;
  readonly #shift: number;
  /** Per minimum block: the allocation's length in minimum blocks at its first block, otherwise 0. */
  readonly #spans: Int32Array;
  /**
   * Two bitmaps per block order. The free map has one bit per block of the
   * order, set while that block is free. The summary has one bit per word of
   * the free map, set while that word is not zero.
   */
  readonly #bits: Int32Array;
  /**
   * Per order, {@link ORDER_FIELDS} integers at `order * ORDER_FIELDS`: the
   * index in {@link #bits} of the first word of the free map, the same for the
   * summary, a summary word index below which every summary word is zero, and
   * the number of free blocks.
   */
  readonly #orderFields: Int32Array;
  /** Bit `order` is set while order `order` has a free block. */
  #orders = 0;
  #allocatedBytes = 0;
  #touchedBytes = 0;

  /**
   * Throws {@link SharedArenaError} unless `size` and `minBlockBytes` are powers
   * of two with `minBlockBytes <= size`.
   */
  constructor(size: number, minBlockBytes: number) {
    if (!isBlockSize(size) || !isBlockSize(minBlockBytes) || minBlockBytes > size) {
      throw new SharedArenaError(
        `Buddy allocator sizes must be powers of two of at most 1 GiB, got ${size} and ${minBlockBytes}`,
      );
    }
    this.size = size;
    this.minBlockBytes = minBlockBytes;
    this.#shift = Math.log2(minBlockBytes);
    this.#maxOrder = Math.log2(size / minBlockBytes);
    const blocks = size / minBlockBytes;
    const orders = this.#maxOrder + 1;
    this.#spans = new Int32Array(blocks);
    this.#orderFields = new Int32Array(orders * ORDER_FIELDS);
    let words = 0;
    for (let order = 0; order < orders; order++) {
      const mapWords = Math.ceil((blocks >>> order) / 32);
      this.#orderFields[order * ORDER_FIELDS + MAP] = words;
      this.#orderFields[order * ORDER_FIELDS + SUMMARY] = words + mapWords;
      words += mapWords + Math.ceil(mapWords / 32);
    }
    this.#bits = new Int32Array(words);
    this.#insert(0, this.#maxOrder);
  }

  /** Bytes in allocations, each rounded up to whole minimum blocks. */
  get allocatedBytes(): number {
    return this.#allocatedBytes;
  }

  /** Highest end offset of any allocation so far: an upper bound on the bytes of the range that callers have written. */
  get touchedBytes(): number {
    return this.#touchedBytes;
  }

  /** Size of the largest block a single allocation can still receive. */
  get largestFreeBytes(): number {
    return this.#orders === 0 ? 0 : this.minBlockBytes << (31 - Math.clz32(this.#orders));
  }

  /**
   * Byte offset of `bytes` rounded up to whole minimum blocks, or `-1` when no
   * free block is large enough. The allocation takes the lowest-addressed free
   * block of the smallest power-of-two order that fits and returns its unused
   * tail to the free blocks, so a request occupies
   * `ceil(bytes / minBlockBytes)` minimum blocks.
   */
  allocate(bytes: number): number {
    const order = this.#order(bytes);
    if (order > this.#maxOrder) {
      return -1;
    }
    const fitting = this.#orders & (-1 << order);
    if (fitting === 0) {
      return -1;
    }
    let found = lowestBit(fitting);
    const block = this.#lowest(found);
    this.#remove(block, found);
    while (found > order) {
      found--;
      this.#insert(block + (1 << found), found);
    }
    const blocks = this.#blocks(bytes);
    // Keep one piece per set bit of `blocks`, from the highest, and free the rest.
    let start = block;
    let piece = order;
    let need = blocks;
    while (need < 1 << piece) {
      piece--;
      const half = 1 << piece;
      if (need <= half) {
        this.#insert(start + half, piece);
      } else {
        start += half;
        need -= half;
      }
    }
    this.#spans[block] = blocks;
    const end = (block + blocks) << this.#shift;
    if (end > this.#touchedBytes) {
      this.#touchedBytes = end;
    }
    this.#allocatedBytes += blocks * this.minBlockBytes;
    return block << this.#shift;
  }

  /** Frees the allocation at `offset` and merges its pieces with free buddies. Returns the freed bytes. */
  free(offset: number): number {
    const first = this.#first(offset);
    const blocks = this.#spans[first]!;
    this.#spans[first] = 0;
    this.#release(first, blocks);
    return blocks * this.minBlockBytes;
  }

  /**
   * Shrinks the allocation at `offset` to `bytes` rounded up to whole minimum
   * blocks and frees the minimum blocks after them. Returns the freed bytes,
   * 0 when the allocation already occupies no more. Throws
   * {@link SharedArenaError} when no allocation starts at `offset`.
   */
  shrink(offset: number, bytes: number): number {
    const first = this.#first(offset);
    const blocks = this.#spans[first]!;
    const kept = Math.min(blocks, this.#blocks(bytes));
    if (kept === blocks) {
      return 0;
    }
    this.#spans[first] = kept;
    this.#release(first + kept, blocks - kept);
    return (blocks - kept) * this.minBlockBytes;
  }

  /** The first minimum block of the allocation at `offset`. Throws {@link SharedArenaError} when none starts there. */
  #first(offset: number): number {
    const first = offset >>> this.#shift;
    const blocks = this.#spans[first];
    if (first << this.#shift !== offset || blocks === undefined || blocks === 0) {
      throw new SharedArenaError(`No allocation at offset ${offset}`);
    }
    return first;
  }

  /**
   * Returns the `count` minimum blocks from `start` to the free blocks, as the
   * largest aligned pieces, and merges each piece with free buddies.
   */
  #release(start: number, count: number): void {
    this.#allocatedBytes -= count * this.minBlockBytes;
    for (let rest = count; rest > 0;) {
      // The largest piece that starts aligned at `start` and fits in `rest`.
      let order = Math.min(31 - Math.clz32(rest), start === 0 ? 31 : lowestBit(start));
      rest -= 1 << order;
      let block = start;
      start += 1 << order;
      while (order < this.#maxOrder) {
        const buddy = block ^ (1 << order);
        if (!this.#isFree(buddy, order)) {
          break;
        }
        this.#remove(buddy, order);
        block &= buddy;
        order++;
      }
      this.#insert(block, order);
    }
  }

  /** Bytes an allocation of `bytes` occupies: `bytes` rounded up to whole minimum blocks. */
  footprint(bytes: number): number {
    return this.#blocks(bytes) * this.minBlockBytes;
  }

  #blocks(bytes: number): number {
    return Math.max(1, Math.ceil(bytes / this.minBlockBytes));
  }

  #order(bytes: number): number {
    return 32 - Math.clz32(this.#blocks(bytes) - 1);
  }

  /** Whether the block of `order` that starts at minimum block `block` is free. */
  #isFree(block: number, order: number): boolean {
    const index = block >>> order;
    const map = this.#orderFields[order * ORDER_FIELDS + MAP]!;
    return ((this.#bits[map + (index >>> 5)]! >>> index) & 1) !== 0;
  }

  /**
   * First minimum block of the lowest free block of `order`, which must have
   * one. It scans the summary from the order's hint, at most one word per 1024
   * blocks of the order.
   */
  #lowest(order: number): number {
    const bits = this.#bits;
    const fields = this.#orderFields;
    const at = order * ORDER_FIELDS;
    const summary = fields[at + SUMMARY]!;
    let word = fields[at + HINT]!;
    while (bits[summary + word] === 0) {
      word++;
    }
    fields[at + HINT] = word;
    const mapWord = (word << 5) | lowestBit(bits[summary + word]!);
    return ((mapWord << 5) | lowestBit(bits[fields[at + MAP]! + mapWord]!)) << order;
  }

  #insert(block: number, order: number): void {
    const bits = this.#bits;
    const fields = this.#orderFields;
    const at = order * ORDER_FIELDS;
    const index = block >>> order;
    const mapWord = index >>> 5;
    const map = fields[at + MAP]! + mapWord;
    const previous = bits[map]!;
    bits[map] = previous | (1 << index);
    if (previous === 0) {
      const word = mapWord >>> 5;
      const summary = fields[at + SUMMARY]! + word;
      bits[summary] = bits[summary]! | (1 << mapWord);
      if (word < fields[at + HINT]!) {
        fields[at + HINT] = word;
      }
    }
    if (fields[at + COUNT]!++ === 0) {
      this.#orders |= 1 << order;
    }
  }

  #remove(block: number, order: number): void {
    const bits = this.#bits;
    const fields = this.#orderFields;
    const at = order * ORDER_FIELDS;
    const index = block >>> order;
    const mapWord = index >>> 5;
    const map = fields[at + MAP]! + mapWord;
    const remaining = bits[map]! & ~(1 << index);
    bits[map] = remaining;
    if (remaining === 0) {
      const summary = fields[at + SUMMARY]! + (mapWord >>> 5);
      bits[summary] = bits[summary]! & ~(1 << mapWord);
    }
    if (--fields[at + COUNT]! === 0) {
      this.#orders &= ~(1 << order);
    }
  }
}

/** Index of the lowest set bit of a non-zero 32-bit value. */
export function lowestBit(value: number): number {
  return 31 - Math.clz32(value & -value);
}

/** Whether `value` is a power of two of at most 1 GiB, so that byte offsets fit in 32-bit integers. */
export function isBlockSize(value: number): boolean {
  return Number.isInteger(value) && value > 0 && value <= 2 ** 30 && (value & (value - 1)) === 0;
}
