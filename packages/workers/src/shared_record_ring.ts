import { WorkerPoolError } from './worker_pool_error.ts';

/** Offsets of ring control fields in the shared buffer header. */
const HEAD = 0;
const TAIL = 32;
const SLEEPING = 64;
const CAPACITY = 96;
const RECORD_BYTES = 97;
const HEADER_BYTES = 512;

/**
 * A single-producer, single-consumer ring of fixed-size records in one
 * SharedArrayBuffer. Each side attaches its own instance to the same buffer.
 *
 * The producer writes a record into {@link reserve}'s slot and calls
 * {@link publish}. The consumer reads {@link peek}'s slot and calls
 * {@link consume}. A consumer that runs out of records parks with
 * {@link waitSync} or {@link waitAsync}. `publish` calls `Atomics.notify` only
 * when the consumer is parked. Publishing while the consumer is active does
 * not call `Atomics.notify`.
 */
export class SharedRecordRing {
  readonly buffer: SharedArrayBuffer;
  readonly capacity: number;
  readonly recordBytes: number;
  readonly view: DataView;
  /** The record area as 32-bit words, for `Atomics` on fields that both threads write. */
  readonly words: Int32Array;
  readonly #control: Int32Array;

  private constructor(buffer: SharedArrayBuffer) {
    this.buffer = buffer;
    this.#control = new Int32Array(buffer, 0, HEADER_BYTES / 4);
    this.capacity = this.#control[CAPACITY]!;
    this.recordBytes = this.#control[RECORD_BYTES]!;
    this.view = new DataView(buffer, HEADER_BYTES);
    this.words = new Int32Array(buffer, HEADER_BYTES);
  }

  /**
   * `capacity` must be a power of two, which keeps slot indexes continuous
   * when the 32-bit counters wrap. `recordBytes` is rounded up to a multiple
   * of 8 so each record starts aligned for `Float64` reads.
   */
  static create(capacity: number, recordBytes: number): SharedRecordRing {
    if (
      !Number.isInteger(capacity) ||
      capacity < 1 ||
      (capacity & (capacity - 1)) !== 0 ||
      !Number.isInteger(recordBytes) ||
      recordBytes < 1
    ) {
      throw new WorkerPoolError('Invalid shared ring size');
    }
    const stride = Math.ceil(recordBytes / 8) * 8;
    const buffer = new SharedArrayBuffer(HEADER_BYTES + capacity * stride);
    const control = new Int32Array(buffer, 0, HEADER_BYTES / 4);
    control[CAPACITY] = capacity;
    control[RECORD_BYTES] = stride;
    return new SharedRecordRing(buffer);
  }

  /** Attaches to a ring that {@link create} made on another thread. */
  static attach(buffer: SharedArrayBuffer): SharedRecordRing {
    const ring = new SharedRecordRing(buffer);
    if (
      ring.capacity < 1 ||
      buffer.byteLength !== HEADER_BYTES + ring.capacity * ring.recordBytes
    ) {
      throw new WorkerPoolError('Shared ring size does not match its buffer');
    }
    return ring;
  }

  /**
   * Byte offset into {@link view} of the slot `ahead` records past the next
   * free one, or `-1` when the ring cannot hold that many unpublished records.
   */
  reserve(ahead = 0): number {
    const tail = Atomics.load(this.#control, TAIL) + ahead;
    if (((tail - Atomics.load(this.#control, HEAD)) | 0) >= this.capacity) {
      return -1;
    }
    return this.#offset(tail);
  }

  /**
   * Makes the next `count` written records visible and wakes a parked
   * consumer. Records past the first must be written at successive slots,
   * each found with {@link reserve}.
   */
  publish(count = 1): void {
    Atomics.add(this.#control, TAIL, count);
    if (Atomics.load(this.#control, SLEEPING) !== 0) {
      Atomics.notify(this.#control, TAIL);
    }
  }

  /** Byte offset into {@link view} of the oldest unconsumed record, or `-1` when the ring is empty. */
  peek(): number {
    const head = Atomics.load(this.#control, HEAD);
    return head === Atomics.load(this.#control, TAIL) ? -1 : this.#offset(head);
  }

  /** Frees the record returned by {@link peek}. */
  consume(): void {
    Atomics.add(this.#control, HEAD, 1);
  }

  /**
   * Blocks this thread until a record is available or `timeoutMs` passes, and
   * returns whether a record is available. Spins `spin` times before parking,
   * which lets a producer that publishes within the spin skip its
   * `Atomics.notify`. Only worker threads may block.
   */
  waitSync(spin: number, timeoutMs: number): boolean {
    for (let index = 0; index < spin; index++) {
      if (this.peek() >= 0) {
        return true;
      }
    }
    const deadline = performance.now() + timeoutMs;
    for (let tail = this.#park(); tail !== null; tail = this.#park()) {
      const remaining = deadline - performance.now();
      const woken = remaining > 0 && Atomics.wait(this.#control, TAIL, tail, remaining);
      this.unpark();
      if (woken === false || woken === 'timed-out') {
        return this.peek() >= 0;
      }
    }
    return true;
  }

  /**
   * Resolves when a record is available, without blocking the event loop.
   * Returns `null` when one is available already, so callers drain without
   * allocating a promise. The consumer stays marked as parked until it calls
   * {@link unpark}; a producer that publishes meanwhile calls `Atomics.notify`,
   * which wakes nothing.
   */
  waitAsync(): Promise<unknown> | null {
    const tail = this.#park();
    if (tail === null) {
      return null;
    }
    const wait = Atomics.waitAsync(this.#control, TAIL, tail);
    if (!wait.async) {
      this.unpark();
      return null;
    }
    return wait.value;
  }

  /** Tells the producer that this consumer no longer needs a notify. */
  unpark(): void {
    Atomics.store(this.#control, SLEEPING, 0);
  }

  /** Wakes a consumer parked in {@link waitAsync} without publishing a record. */
  wake(): void {
    Atomics.notify(this.#control, TAIL);
  }

  /**
   * Marks the consumer parked, then rechecks the ring. Returns the tail to wait
   * on, or `null` (with the mark cleared) when a record arrived meanwhile.
   */
  #park(): number | null {
    Atomics.store(this.#control, SLEEPING, 1);
    const tail = Atomics.load(this.#control, TAIL);
    if (tail !== Atomics.load(this.#control, HEAD)) {
      this.unpark();
      return null;
    }
    return tail;
  }

  #offset(sequence: number): number {
    return (sequence & (this.capacity - 1)) * this.recordBytes;
  }
}
