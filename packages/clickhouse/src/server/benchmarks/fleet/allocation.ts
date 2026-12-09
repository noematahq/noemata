import { GCProfiler, getHeapStatistics } from 'node:v8';

/** Garbage collections of one kind: how many ran and their total pause in milliseconds. */
export interface Collections {
  count: number;
  ms: number;
}

/** Main-thread allocation and garbage collection over one window. */
export interface Allocation {
  /** Bytes allocated on the main thread's V8 heap; ArrayBuffer backing stores are not included. */
  bytes: number;
  /** Scavenges and minor mark-sweeps of the young generation. */
  minor: Collections;
  /** Full mark-compacts. */
  major: Collections;
  /** Every collection, including incremental marking steps and weak-callback processing. */
  all: Collections;
}

const MINOR = new Set(['Scavenge', 'MinorMarkSweep']);

/**
 * Measures the main-thread allocation between construction and `stop()`.
 *
 * V8's used heap size grows only by allocation and shrinks only during a
 * collection, so the allocated bytes are the growth of the used size between
 * collections. `GCProfiler` reads the used size before and after every
 * collection without changing when collections run.
 */
export class AllocationMeter {
  readonly #profiler = new GCProfiler();
  readonly #startUsed: number;

  constructor() {
    this.#profiler.start();
    this.#startUsed = getHeapStatistics().used_heap_size;
  }

  stop(): Allocation {
    const endUsed = getHeapStatistics().used_heap_size;
    const { statistics } = this.#profiler.stop();
    let bytes = 0;
    let used = this.#startUsed;
    const minor = { count: 0, ms: 0 };
    const major = { count: 0, ms: 0 };
    const all = { count: 0, ms: 0 };
    for (const collection of statistics) {
      bytes += collection.beforeGC.heapStatistics.usedHeapSize - used;
      used = collection.afterGC.heapStatistics.usedHeapSize;
      const ms = collection.cost / 1000;
      const kind = MINOR.has(collection.gcType)
        ? minor
        : collection.gcType === 'MarkSweepCompact'
          ? major
          : null;
      if (kind !== null) {
        kind.count += 1;
        kind.ms += ms;
      }
      all.count += 1;
      all.ms += ms;
    }
    return { bytes: bytes + endUsed - used, minor, major, all };
  }
}
