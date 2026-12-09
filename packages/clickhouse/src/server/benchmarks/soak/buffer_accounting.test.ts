import { describe, expect, it } from 'vitest';
import { createBufferAccounting, type WorkerBufferSample } from './buffer_accounting.ts';
import { noCollections, type HeapSample } from './heap_accounting.ts';

/** A heap sample whose sizes all equal `physical`. */
function heapSample(physical: number): HeapSample {
  const space = { committed: physical, used: physical, physical };
  return {
    heapTotal: physical,
    heapUsed: physical,
    physical,
    malloced: physical,
    spaces: { new_space: space, old_space: space },
    gc: noCollections(),
  };
}

/** `heaps` are the physical sizes of successive heap reads; later reads return 0. */
function accounting(heaps: number[] = []) {
  const reported: WorkerBufferSample[] = [];
  let read = 0;
  return {
    reported,
    buffers: createBufferAccounting('natural', {
      report: (sample) => reported.push(sample),
      workers: () => reported,
      heap: () => heapSample(heaps[read++] ?? 0),
      pageBytes: 4096,
    }),
  };
}

/** Returns snapshot counters that do not depend on process memory. */
function counters({ buffers }: ReturnType<typeof accounting>) {
  const { created, buffers: count, unowned, ownerMaximum, owners } = buffers.snapshot();
  return { created, count, unowned, ownerMaximum, owners };
}

const none = { ipc: 0, copy_out: 0, transport_copy: 0, built: 0 };

describe('createBufferAccounting', () => {
  it('counts each buffer once under its first adopting occurrence', async () => {
    const state = accounting();
    const shared = new ArrayBuffer(64);
    await state.buffers.occurrence(async () => {
      state.buffers.adopt(shared, 'ipc');
      state.buffers.adopt(shared, 'built');
      state.buffers.adopt(new ArrayBuffer(16), 'copy_out');
    });
    await state.buffers.occurrence(async () => {
      state.buffers.adopt(shared, 'ipc');
      state.buffers.adopt(new ArrayBuffer(8), 'copy_out');
    });
    state.buffers.adopt(new ArrayBuffer(4), 'built');

    expect(counters(state)).toEqual({
      created: { ...none, ipc: 64, copy_out: 24, built: 4 },
      count: { ...none, ipc: 1, copy_out: 2, built: 1 },
      unowned: { ...none, built: 4 },
      ownerMaximum: { ...none, ipc: 64, copy_out: 16 },
      owners: 2,
    });
  });

  it('adopts the unshared buffers of constructed storage and skips deferred storage', () => {
    const state = accounting();
    const values = new Float64Array(4);
    const dictionary = { data: [{ values: new Uint8Array(3) }] };
    const storage = {
      children: [
        { data: [{ values, validity: new Uint8Array(values.buffer, 0, 1) }] },
        { data: [{ values: new Int32Array(new SharedArrayBuffer(8)), dictionary }] },
        { data: [{ children: [{ offsets: new Int32Array(2), data: [new Uint8Array(5)] }] }] },
      ],
    };
    state.buffers.table(storage);
    state.buffers.table(storage);
    state.buffers.table({ ipc: new Uint8Array(100), children: [] });

    expect(counters(state)).toMatchObject({
      created: { ...none, built: 32 + 3 + 8 + 5 },
      count: { ...none, built: 4 },
    });
  });

  it('ends a task when the next one starts and reports every sixteenth task', () => {
    const state = accounting();
    for (let index = 0; index < 33; index++) {
      state.buffers.task();
      state.buffers.adopt(new ArrayBuffer(index), 'built');
    }

    expect(state.reported.map(({ tasks, owners }) => ({ tasks, owners }))).toEqual([
      { tasks: 16, owners: 15 },
      { tasks: 32, owners: 31 },
    ]);
    expect(counters(state)).toMatchObject({ ownerMaximum: { ...none, built: 31 }, owners: 32 });
  });

  it('counts each arena page covered by an allocated block once', () => {
    const state = accounting();
    state.buffers.arenaWrite({ segment: 0, offset: 0, length: 1024 });
    state.buffers.arenaWrite({ segment: 0, offset: 1024, length: 1024 });
    state.buffers.arenaWrite({ segment: 0, offset: 4095, length: 2 });
    state.buffers.arenaWrite({ segment: 0, offset: 3 * 4096, length: 4096 });
    state.buffers.arenaWrite({ segment: 1, offset: 0, length: 1 });
    state.buffers.arenaWrite({ segment: 1, offset: 4096, length: 0 });

    expect(state.buffers.snapshot().arenaWrittenBytes).toBe(4 * 4096);
  });

  it('reports on demand and keeps the heap sample with the highest physical size', () => {
    const state = accounting([10, 30, 20]);
    state.buffers.report();
    state.buffers.report();
    state.buffers.task();
    state.buffers.report();

    expect(
      state.reported.map(({ tasks, heap, peakHeap }) => ({
        tasks,
        physical: heap.physical,
        peak: peakHeap.physical,
      })),
    ).toEqual([
      { tasks: 0, physical: 10, peak: 10 },
      { tasks: 0, physical: 30, peak: 30 },
      { tasks: 1, physical: 20, peak: 30 },
    ]);
  });
});
