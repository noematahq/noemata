import { constants, PerformanceObserver } from 'node:perf_hooks';
import { getHeapSpaceStatistics, getHeapStatistics } from 'node:v8';

/** Sizes of one V8 heap space, from `v8.getHeapSpaceStatistics()`. */
export interface HeapSpaceSample {
  /** Bytes the space has reserved from the system (`space_size`). */
  committed: number;
  /** Bytes of live and not yet collected objects (`space_used_size`). */
  used: number;
  /** Bytes of the space that are backed by physical memory (`physical_space_size`). */
  physical: number;
}

/** Collections of one isolate since its accounting started, from `gc` performance entries. */
export interface GCCounts {
  scavenges: number;
  markCompacts: number;
  incremental: number;
  weakCallbacks: number;
  /** Total pause time of the scavenges and mark-compacts above. */
  scavengeMs: number;
  markCompactMs: number;
}

/** The V8 heap of one isolate. */
export interface HeapSample {
  heapTotal: number;
  heapUsed: number;
  /** Physical bytes of all heap spaces (`total_physical_size`). */
  physical: number;
  /** Bytes V8 allocated with `malloc` outside the heap spaces (`malloced_memory`). */
  malloced: number;
  /** Spaces by V8 name, such as `new_space` and `old_space`. */
  spaces: Record<string, HeapSpaceSample>;
  gc: GCCounts;
}

/** Counts of an isolate before its first collection. */
export function noCollections(): GCCounts {
  return {
    scavenges: 0,
    markCompacts: 0,
    incremental: 0,
    weakCallbacks: 0,
    scavengeMs: 0,
    markCompactMs: 0,
  };
}

/** Reads the heap of the calling isolate and counts its collections. */
export interface HeapAccounting {
  sample(): HeapSample;
  /** Stops counting collections. */
  [Symbol.dispose](): void;
}

/**
 * Starts counting collections of the calling isolate. The counts arrive with
 * `gc` performance entries, which Node delivers in a later task than the
 * collection.
 */
export function createHeapAccounting(): HeapAccounting {
  const gc = noCollections();
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      // `@types/node` declares no `detail` on the `PerformanceEntry` of a `gc` entry.
      switch ((Reflect.get(entry, 'detail') as { kind: number }).kind) {
        case constants.NODE_PERFORMANCE_GC_MINOR:
          gc.scavenges++;
          gc.scavengeMs += entry.duration;
          break;
        case constants.NODE_PERFORMANCE_GC_MAJOR:
          gc.markCompacts++;
          gc.markCompactMs += entry.duration;
          break;
        case constants.NODE_PERFORMANCE_GC_INCREMENTAL:
          gc.incremental++;
          break;
        case constants.NODE_PERFORMANCE_GC_WEAKCB:
          gc.weakCallbacks++;
          break;
      }
    }
  });
  observer.observe({ entryTypes: ['gc'] });
  return {
    sample() {
      const heap = getHeapStatistics();
      return {
        heapTotal: heap.total_heap_size,
        heapUsed: heap.used_heap_size,
        physical: heap.total_physical_size,
        malloced: heap.malloced_memory,
        spaces: Object.fromEntries(
          getHeapSpaceStatistics().map((space) => [
            space.space_name,
            {
              committed: space.space_size,
              used: space.space_used_size,
              physical: space.physical_space_size,
            },
          ]),
        ),
        gc: { ...gc },
      };
    },
    [Symbol.dispose]() {
      observer.disconnect();
    },
  };
}
