/* eslint-disable no-console -- Benchmark output is the machine-readable result. */
import assert from 'node:assert/strict';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { ArenaReader } from '@noemata/table/arena_reader.ts';
import { SharedArena } from '@noemata/table/shared_arena.ts';

/**
 * Measures resident memory while forwarding large tables to one worker:
 * `node arena_rss.mjs <sab | arena | arena-small> [tables] [MiB per table]`.
 *
 * The main thread fills each table and sends it to the worker. The worker
 * reads one byte per page, then replies. The main thread keeps the last four
 * tables. `sab` sends a new SharedArrayBuffer for each table. `arena` and
 * `arena-small` allocate from a 64 MiB or 16 MiB arena and send references.
 * The main thread releases each task lease after the worker replies and
 * releases a table lease when the table leaves the four-table window. Tables
 * that do not fit use a new SharedArrayBuffer.
 */
setFlagsFromString('--expose-gc');
const gc = /** @type {() => void} */ (runInNewContext('gc'));

if (!isMainThread) {
  const port = /** @type {import('node:worker_threads').MessagePort} */ (parentPort);
  const reader = workerData.arena === null ? null : new ArenaReader(workerData.arena);
  port.on('message', (message) => {
    if (message === 'gc') {
      gc();
      port.postMessage(process.memoryUsage().arrayBuffers);
      return;
    }
    const bytes =
      'buffer' in message
        ? new Uint8Array(message.buffer)
        : /** @type {ArenaReader} */ (reader).bytes(message.reference);
    let sum = 0;
    for (let index = 0; index < bytes.length; index += 4096) {
      sum += bytes[index];
    }
    if ('reference' in message) {
      /** @type {ArenaReader} */ (reader).validate(message.reference);
    }
    port.postMessage(sum);
  });
} else {
  const [mode = 'sab', tablesText = '32', mibText = '4'] = process.argv.slice(2);
  assert(['sab', 'arena', 'arena-small'].includes(mode));
  const tables = Number(tablesText);
  const tableBytes = Number(mibText) * 2 ** 20;
  const arena =
    mode === 'sab'
      ? null
      : new SharedArena({
          budgetBytes: (mode === 'arena' ? 64 : 16) * 2 ** 20,
          segmentBytes: (mode === 'arena' ? 64 : 16) * 2 ** 20,
          minBlockBytes: 512,
          outsideBytes: () => 0,
        });
  const worker = new Worker(new URL(import.meta.url), {
    workerData: { arena: arena?.handle ?? null },
  });
  /** @param {unknown} message */
  const call = (message) =>
    new Promise((resolve) => {
      worker.once('message', resolve);
      worker.postMessage(message);
    });
  const mib = () => Number((process.memoryUsage().rss / 2 ** 20).toFixed(1));
  await call('gc');
  const baseline = mib();
  let peak = baseline;
  const sampler = setInterval(() => (peak = Math.max(peak, mib())), 5);
  /** @type {{ release(): void }[]} */
  const window = [];
  let fallbacks = 0;
  for (let table = 0; table < tables; table++) {
    const lease = arena?.allocate(tableBytes) ?? null;
    if (lease === null) {
      const buffer = new SharedArrayBuffer(tableBytes);
      new Uint8Array(buffer).fill(table & 0xff);
      fallbacks += arena === null ? 0 : 1;
      await call({ buffer });
      window.push({ release: () => {} });
    } else {
      lease.bytes().fill(table & 0xff);
      // The task lease is released when the worker's reply arrives.
      const read = lease.retain();
      await call({ reference: lease.reference });
      read.release();
      window.push(lease);
    }
    peak = Math.max(peak, mib());
    if (window.length > 4) {
      /** @type {{ release(): void }} */ (window.shift()).release();
    }
  }
  clearInterval(sampler);
  window.splice(0).forEach((entry) => entry.release());
  await new Promise((resolve) => setTimeout(resolve, 1000));
  const settled = mib();
  gc();
  await new Promise((resolve) => setTimeout(resolve, 200));
  const afterMainGC = mib();
  const workerArrayBuffers = Number(await call('gc'));
  await new Promise((resolve) => setTimeout(resolve, 200));
  const afterWorkerGC = mib();
  await worker.terminate();
  console.log(
    JSON.stringify({
      mode,
      forwarded_mib: (tables * tableBytes) / 2 ** 20,
      baseline_mib: baseline,
      peak_mib: peak,
      settled_mib: settled,
      after_main_gc_mib: afterMainGC,
      after_worker_gc_mib: afterWorkerGC,
      main_array_buffers_mib: Number((process.memoryUsage().arrayBuffers / 2 ** 20).toFixed(1)),
      worker_array_buffers_mib: Number((workerArrayBuffers / 2 ** 20).toFixed(1)),
      arena_fallbacks: fallbacks,
      arena_peak_allocated_mib: arena === null ? null : arena.stats().peakAllocatedBytes / 2 ** 20,
    }),
  );
}
