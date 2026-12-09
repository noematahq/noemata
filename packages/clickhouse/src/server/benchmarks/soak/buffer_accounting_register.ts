import { execFileSync } from 'node:child_process';
import { BroadcastChannel, isMainThread, threadId } from 'node:worker_threads';
import { createBufferAccounting, type WorkerBufferSample } from './buffer_accounting.ts';
import { createHeapAccounting } from './heap_accounting.ts';
import { registerSourceInsertions, type SourceInsertion } from './source_insertions.ts';

// `--import` loads this module in the benchmark process and each SQL worker.
const channel = new BroadcastChannel('soak-buffers');
channel.unref();
const samples = new Map<number, WorkerBufferSample>();
if (isMainThread) {
  const onSample: typeof channel.onmessage = (event) => {
    const { thread, sample } = (event as { data: { thread: number; sample: WorkerBufferSample } })
      .data;
    samples.set(thread, sample);
  };
  channel.onmessage = onSample;
}
// Workers copy the main thread's environment when they start.
process.env.SOAK_PAGE_BYTES ??= execFileSync('getconf', ['PAGESIZE'], { encoding: 'utf8' }).trim();
// Counts collections for the life of the isolate.
const heap = createHeapAccounting();
const accounting = createBufferAccounting(
  process.env.SOAK_BUFFERS === 'floor' ? 'floor' : 'natural',
  {
    report: (sample) => channel.postMessage({ thread: threadId, sample }),
    workers: () => [...samples.values()],
    heap: () => heap.sample(),
    pageBytes: Number(process.env.SOAK_PAGE_BYTES),
  },
);
globalThis.soakBuffers = accounting;
if (!isMainThread) {
  // A worker without tasks reports only on this timer, which runs between tasks.
  setInterval(() => accounting.report(), 50).unref();
}

/** Insertions applied to production sources in the benchmark process. */
const insertions: SourceInsertion[] = [
  {
    path: 'packages/table/src/deferred_arrow.ts',
    anchor: '    this.ipc = options.ipc;',
    replacement:
      "    this.ipc = options.ipc;\n    if (options.ipc !== null) { globalThis.soakBuffers.adopt(options.ipc.buffer, 'ipc'); }",
  },
  {
    path: 'packages/frames/src/shared/db/sql_worker_arena.ts',
    anchor: '    const copy = this.arena.reader.bytes(block).slice();',
    replacement:
      "    const copy = this.arena.reader.bytes(block).slice();\n    globalThis.soakBuffers.adopt(copy.buffer, 'copy_out');",
  },
  {
    path: 'packages/table/src/arrow_transport_storage.ts',
    anchor:
      '  return shared && canShareArrowBuffers() ? new SharedArrayBuffer(size) : new ArrayBuffer(size);',
    replacement:
      "  const allocated = shared && canShareArrowBuffers() ? new SharedArrayBuffer(size) : new ArrayBuffer(size);\n  globalThis.soakBuffers.adopt(allocated, 'transport_copy');\n  return allocated;",
  },
  {
    path: 'packages/table/src/table.ts',
    anchor: '    this.#data = arrow;',
    replacement: '    this.#data = arrow;\n    globalThis.soakBuffers.table(arrow);',
  },
  {
    path: 'packages/table/src/shared_arena.ts',
    anchor: '    const block = this.#allocate(bytes);',
    replacement:
      '    const block = this.#allocate(bytes);\n    if (block !== null) { globalThis.soakBuffers.arenaWrite(block.reference); }',
  },
  {
    path: 'packages/frames/src/shared/db/execute_sql_worker.ts',
    anchor: '    const reference = { ...result, length: bytes };',
    replacement:
      '    const reference = { ...result, length: bytes };\n    globalThis.soakBuffers.arenaWrite(reference);',
  },
  {
    path: 'packages/frames/src/shared/db/execute_sql_worker.ts',
    anchor: '  const reader = new SQLWireReader(input);',
    replacement: '  globalThis.soakBuffers.task();\n  const reader = new SQLWireReader(input);',
  },
];
registerSourceInsertions(insertions);
