import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { ArenaReference } from '@noemata/table/arena_reader.ts';
import type { HeapSample } from './heap_accounting.ts';

/**
 * Where a buffer was allocated:
 * - `ipc`: Arrow IPC bytes a table keeps, such as a database response.
 * - `copy_out`: the copy of a SQL worker result taken from its arena block.
 * - `transport_copy`: a column copied for a worker message outside the arena.
 * - `built`: any other buffer of a table constructed in this isolate.
 */
export type BufferOrigin = 'ipc' | 'copy_out' | 'transport_copy' | 'built';

const ORIGINS: readonly BufferOrigin[] = ['ipc', 'copy_out', 'transport_copy', 'built'];

export type BufferBytes = Record<BufferOrigin, number>;

/** A main-thread workflow occurrence or a SQL worker task. */
interface BufferOwner {
  ended: boolean;
  created: BufferBytes;
  /** Bytes not yet finalized. Maintained in `floor` mode only. */
  outstanding: BufferBytes;
}

interface Entry {
  owner: BufferOwner | null;
  origin: BufferOrigin;
  bytes: number;
}

export interface BufferSnapshot {
  arrayBuffers: number;
  external: number;
  created: BufferBytes;
  buffers: BufferBytes;
  /** Created outside an occurrence or task. */
  unowned: BufferBytes;
  /** Maximum bytes created by one owner, and the number of ended owners. */
  ownerMaximum: BufferBytes;
  owners: number;
  /** `floor` mode only: bytes not finalized, in total and for ended owners. */
  outstanding: BufferBytes | null;
  endedOutstanding: BufferBytes | null;
  heap: HeapSample;
  /**
   * Bytes of the arena pages that this isolate has written since it started:
   * the blocks it allocated on the main thread, and the parts of task result
   * blocks that a SQL worker wrote.
   */
  arenaWrittenBytes: number;
}

/** One SQL worker's counters, as last reported to the main thread. */
export interface WorkerBufferSample extends BufferSnapshot {
  tasks: number;
  peakArrayBuffers: number;
  /** `arrayBuffers` after each forced collection, in `floor` mode. */
  floors: number[];
  /** The reported heap sample with the highest `physical` size. */
  peakHeap: HeapSample;
}

export interface BufferAccounting {
  readonly mode: 'natural' | 'floor';
  adopt(buffer: ArrayBufferLike, origin: BufferOrigin): void;
  /** Counts unseen buffers in a table's Arrow storage as `built`. */
  table(storage: object): void;
  /** Records an arena block that this isolate allocated and will write. */
  arenaWrite(block: Pick<ArenaReference, 'segment' | 'offset' | 'length'>): void;
  /** Marks the start of a SQL task in a worker. */
  task(): void;
  /** Sends a worker sample to the main thread. */
  report(): void;
  /** Runs `work` as one occurrence, then ends it. */
  occurrence<T>(work: () => Promise<T>): Promise<T>;
  snapshot(): BufferSnapshot;
  /** Runs collections until finalizers have run, then returns remaining bytes. */
  collect(): Promise<BufferSnapshot>;
  /** The last sample each SQL worker reported. */
  workers(): WorkerBufferSample[];
}

declare global {
  var soakBuffers: BufferAccounting | undefined;
}

/**
 * Counts buffers in one isolate. `report` receives a worker sample every 16
 * tasks and on each call to `BufferAccounting.report`. `workers` returns the
 * samples received by the main thread. `heap` reads the isolate's heap.
 * `pageBytes` is the system page size, the unit of `arenaWrittenBytes`.
 */
export function createBufferAccounting(
  mode: BufferAccounting['mode'],
  options: {
    report: (sample: WorkerBufferSample) => void;
    workers: () => WorkerBufferSample[];
    heap: () => HeapSample;
    pageBytes: number;
  },
): BufferAccounting {
  const zero = (): BufferBytes => ({ ipc: 0, copy_out: 0, transport_copy: 0, built: 0 });
  const created = zero();
  const buffers = zero();
  const unowned = zero();
  const ownerMaximum = zero();
  const outstanding = zero();
  const endedOutstanding = zero();
  let owners = 0;

  /** Deduplicates buffers shared by tables or columns without delaying collection. */
  const seen = new WeakSet<ArrayBufferLike>();
  const seenStorage = new WeakSet<object>();
  /**
   * A registered buffer is released by a major collection only, so registration
   * raises the bytes held during normal execution. `floor` mode registers
   * buffers and reads the counters only after a forced major collection.
   */
  const registry =
    mode === 'floor'
      ? new FinalizationRegistry<Entry>(({ owner, origin, bytes }) => {
          outstanding[origin] -= bytes;
          if (owner !== null) {
            owner.outstanding[origin] -= bytes;
            if (owner.ended) {
              endedOutstanding[origin] -= bytes;
            }
          }
        })
      : null;
  const occurrences = new AsyncLocalStorage<BufferOwner>();
  let task: BufferOwner | null = null;
  let tasks = 0;
  let peakArrayBuffers = 0;
  const floors: number[] = [];
  let peakHeap: HeapSample | null = null;
  /** One byte per page of each arena segment, set once an `arenaWrite` block covers the page. */
  const writtenPages: Uint8Array[] = [];
  let writtenPageCount = 0;

  function end(owner: BufferOwner): void {
    owner.ended = true;
    owners++;
    for (const origin of ORIGINS) {
      ownerMaximum[origin] = Math.max(ownerMaximum[origin], owner.created[origin]);
      endedOutstanding[origin] += owner.outstanding[origin];
    }
  }

  function snapshot(): BufferSnapshot {
    const usage = process.memoryUsage();
    return {
      arrayBuffers: usage.arrayBuffers,
      external: usage.external,
      created: { ...created },
      buffers: { ...buffers },
      unowned: { ...unowned },
      ownerMaximum: { ...ownerMaximum },
      owners,
      outstanding: registry === null ? null : { ...outstanding },
      endedOutstanding: registry === null ? null : { ...endedOutstanding },
      heap: options.heap(),
      arenaWrittenBytes: writtenPageCount * options.pageBytes,
    };
  }

  function report(): void {
    const sample = snapshot();
    peakArrayBuffers = Math.max(peakArrayBuffers, sample.arrayBuffers);
    if (peakHeap === null || sample.heap.physical > peakHeap.physical) {
      peakHeap = sample.heap;
    }
    options.report({ ...sample, tasks, peakArrayBuffers, floors, peakHeap });
  }

  interface StorageBatch {
    validity?: ArrayBufferView;
    values?: ArrayBufferView;
    offsets?: ArrayBufferView;
    sizes?: ArrayBufferView;
    typeIds?: ArrayBufferView;
    data?: ArrayBufferView[];
    children?: StorageBatch[];
    dictionary?: StorageColumn;
  }
  interface StorageColumn {
    data: StorageBatch[];
  }

  const accounting: BufferAccounting = {
    mode,
    adopt(buffer, origin) {
      if (seen.has(buffer)) {
        return;
      }
      seen.add(buffer);
      const bytes = buffer.byteLength;
      const owner = occurrences.getStore() ?? task;
      created[origin] += bytes;
      buffers[origin]++;
      if (owner === null) {
        unowned[origin] += bytes;
      } else {
        owner.created[origin] += bytes;
      }
      if (registry !== null) {
        outstanding[origin] += bytes;
        if (owner !== null) {
          owner.outstanding[origin] += bytes;
          if (owner.ended) {
            endedOutstanding[origin] += bytes;
          }
        }
        registry.register(buffer, { owner, origin, bytes });
      }
    },
    arenaWrite({ segment, offset, length }) {
      const end = Math.ceil((offset + length) / options.pageBytes);
      let pages = writtenPages[segment] ?? new Uint8Array(0);
      if (pages.length < end) {
        const grown = new Uint8Array(Math.max(end, 2 * pages.length));
        grown.set(pages);
        pages = grown;
        writtenPages[segment] = grown;
      }
      for (let page = Math.floor(offset / options.pageBytes); page < end; page++) {
        writtenPageCount += 1 - pages[page]!;
        pages[page] = 1;
      }
    },
    table(storage) {
      // Allocation sites count IPC bytes, arena blocks, and received packets.
      if ('ipc' in storage || seenStorage.has(storage)) {
        return;
      }
      seenStorage.add(storage);
      const columns = new Set<StorageColumn>();
      const view = (data: ArrayBufferView | undefined): void => {
        // Shared buffers belong to the arena or to transport copies.
        if (data !== undefined && data.buffer instanceof ArrayBuffer) {
          accounting.adopt(data.buffer, 'built');
        }
      };
      const batch = (data: StorageBatch): void => {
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
      };
      const column = (value: StorageColumn): void => {
        if (!columns.has(value)) {
          columns.add(value);
          value.data.forEach(batch);
        }
      };
      (storage as { children: StorageColumn[] }).children.forEach(column);
    },
    task() {
      if (task !== null) {
        end(task);
      }
      task = { ended: false, created: zero(), outstanding: zero() };
      tasks++;
      if (mode === 'floor' && tasks % 640 === 0) {
        assert(global.gc);
        global.gc();
        floors.push(process.memoryUsage().arrayBuffers);
      }
      if (tasks % 16 === 0) {
        report();
      }
    },
    report,
    async occurrence(work) {
      const owner: BufferOwner = { ended: false, created: zero(), outstanding: zero() };
      try {
        return await occurrences.run(owner, work);
      } finally {
        end(owner);
      }
    },
    snapshot,
    async collect() {
      assert(global.gc);
      // Finalizers run in a task after the collection that found their targets.
      for (let i = 0; i < 4; i++) {
        global.gc();
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      return snapshot();
    },
    workers: options.workers,
  };
  return accounting;
}
