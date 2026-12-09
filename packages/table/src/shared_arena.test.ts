import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { afterEach, expect, it } from 'vitest';
import type { ArenaReference } from './arena_reader.ts';
import { ArenaLease, SharedArena } from './shared_arena.ts';
import { ArenaStaleReadError, SharedArenaError } from './shared_arena_errors.ts';
import type { ArenaWorkerCommand, ArenaWorkerReply } from './testing/arena_worker.ts';

const options = {
  budgetBytes: 8192,
  segmentBytes: 4096,
  minBlockBytes: 512,
  outsideBytes: () => 0,
} as const;

const workers: Worker[] = [];

afterEach(async () => {
  await Promise.all(workers.splice(0).map((worker) => worker.terminate()));
});

/** Starts a worker over the memory of `arena` that answers {@link ArenaWorkerCommand}s. */
function startWorker(arena: SharedArena) {
  const worker = new Worker(new URL('./testing/arena_worker.ts', import.meta.url), {
    workerData: { handle: arena.handle },
  });
  workers.push(worker);
  const call = async (command: ArenaWorkerCommand) => {
    worker.postMessage(command);
    const [reply] = (await once(worker, 'message')) as [ArenaWorkerReply];
    return reply;
  };
  const isValid = async (reference: ArenaReference) => {
    const reply = await call({ validate: { reference } });
    return 'valid' in reply && reply.valid;
  };
  return { worker, call, isValid };
}

it('rejects sizes that are not powers of two, blocks below 64 bytes, and partial segments', () => {
  const invalid = [
    { ...options, segmentBytes: 3000 },
    { ...options, minBlockBytes: 32 },
    { ...options, minBlockBytes: 500 },
    { ...options, minBlockBytes: 8192 },
    { ...options, budgetBytes: 6144 },
    { ...options, budgetBytes: 0 },
    { ...options, segmentBytes: 2 ** 31 },
  ];
  for (const sizes of invalid) {
    expect(() => new SharedArena(sizes)).toThrow(SharedArenaError);
  }
});

it('frees a block when its last lease is released', () => {
  const arena = new SharedArena(options);
  const lease = arena.allocate(700)!;
  const second = lease.retain();
  lease.release();
  lease.release();
  expect(arena.stats()).toMatchObject({ allocatedBytes: 1024, requestedBytes: 700, liveBlocks: 1 });
  {
    using disposed = second;
    expect(disposed.reference.length).toBe(700);
  }
  expect(arena.stats()).toMatchObject({ allocatedBytes: 0, requestedBytes: 0, liveBlocks: 0 });
  expect(() => lease.bytes()).toThrow(SharedArenaError);
});

it('returns null when a request does not fit, counting oversized requests apart from exhaustion', () => {
  const arena = new SharedArena(options);
  const leases = [arena.allocate(4096), arena.allocate(4096)];
  expect(arena.allocate(1)).toBeNull();
  expect(arena.allocate(8192)).toBeNull();
  leases.forEach((lease) => lease?.release());
  expect(arena.allocate(4096)).toBeInstanceOf(ArenaLease);
  expect(arena.stats()).toMatchObject({ exhausted: 1, oversized: 1, peakAllocatedBytes: 8192 });
});

it('reports the highest end offset handed out in each segment as touched bytes', () => {
  const arena = new SharedArena(options);
  const leases = [arena.allocate(600), arena.allocate(100), arena.allocate(4096)];
  expect(arena.stats().touchedBytes).toBe(1536 + 4096);
  leases.forEach((lease) => lease?.release());
  arena.allocate(100)!.release();
  expect(arena.stats()).toMatchObject({ allocatedBytes: 0, touchedBytes: 1536 + 4096 });
});

it('rejects a read of zero bytes that starts at the end of a segment', () => {
  const arena = new SharedArena(options);
  const end = { segment: 1, offset: options.segmentBytes, length: 0, generation: 0 };
  expect(() => arena.reader.bytes(end)).toThrow(SharedArenaError);
});

it('advances the generation of a freed block so references to it fail validation', () => {
  const arena = new SharedArena(options);
  const lease = arena.allocate(16)!;
  const reference = lease.reference;
  lease.bytes().fill(1);
  expect(arena.reader.bytes(reference)[0]).toBe(1);
  lease.release();
  expect(() => arena.reader.bytes(reference)).toThrow(ArenaStaleReadError);
  const reused = arena.allocate(16)!;
  expect(reused.reference).toEqual({ ...reference, generation: reference.generation + 1 });
  expect(() => arena.reader.validate(reference)).toThrow(ArenaStaleReadError);
});

it('lets a worker detect that the main thread freed and reused an input block', async () => {
  const arena = new SharedArena(options);
  const { isValid } = startWorker(arena);
  const input = arena.allocate(3000)!;
  const reference = input.reference;
  const task = input.retain();
  expect(await isValid(reference)).toBe(true);
  input.release();
  expect(await isValid(reference)).toBe(true);
  task.release();
  const reused = arena.allocate(3000)!;
  expect(reused.reference.offset).toBe(reference.offset);
  expect(await isValid(reference)).toBe(false);
  expect(await isValid(reused.reference)).toBe(true);
});

it('lets a worker write into a block that the main thread allocated', async () => {
  const arena = new SharedArena(options);
  const { call } = startWorker(arena);
  const lease = arena.allocate(600)!;
  const reply = await call({ write: { reference: lease.reference, value: 9 } });
  expect({ reply, first: lease.bytes()[0], last: lease.bytes()[599] }).toEqual({
    reply: { written: 600 },
    first: 9,
    last: 9,
  });
  lease.release();
});

it('shrinks a block, frees its tail, and keeps the generation of its first block', () => {
  const arena = new SharedArena(options);
  const lease = arena.allocate(3000)!;
  const second = lease.retain();
  const before = { reference: lease.reference, stats: arena.stats() };
  lease.shrink(600);
  const shrunk = { reference: second.reference, stats: arena.stats() };
  // The freed tail serves a new allocation in the same segment.
  const tail = arena.allocate(2048)!;
  lease.shrink(600);
  expect(() => lease.shrink(700)).toThrow(SharedArenaError);
  expect({
    before: { length: before.reference.length, allocated: before.stats.allocatedBytes },
    shrunk: {
      reference: shrunk.reference,
      allocated: shrunk.stats.allocatedBytes,
      requested: shrunk.stats.requestedBytes,
    },
    tail: { segment: tail.reference.segment, offset: tail.reference.offset },
    valid: (() => {
      arena.reader.validate(shrunk.reference);
      return true;
    })(),
    blockBytes: [1, 512, 513, 1500, 4096].map((bytes) => arena.blockBytes(bytes)),
  }).toEqual({
    before: { length: 3000, allocated: 3072 },
    shrunk: {
      reference: { ...before.reference, length: 600 },
      allocated: 1024,
      requested: 600,
    },
    tail: { segment: before.reference.segment, offset: before.reference.offset + 2048 },
    valid: true,
    blockBytes: [512, 512, 1024, 2048, 4096],
  });
  lease.release();
  second.release();
  tail.release();
  expect(arena.stats()).toMatchObject({ allocatedBytes: 0, requestedBytes: 0, liveBlocks: 0 });
  expect(() => lease.shrink(1)).toThrow(SharedArenaError);
});

it('refuses an allocation that only the bytes outside the segments make too large', () => {
  let outside = 0;
  const arena = new SharedArena({ ...options, outsideBytes: () => outside });
  const lease = arena.allocate(4096)!;
  outside = 2048;
  const free = { free: arena.freeBytes, blocks: arena.blockBudgetBytes };
  // 4 KiB live and 2 KiB outside leave 2 KiB of the 8 KiB budget.
  const refused = arena.allocate(3000);
  const fits = arena.allocate(2048)!;
  outside = 3072;
  // The outside bytes grew past the room that the live blocks left.
  const overrun = { free: arena.freeBytes, refused: arena.allocate(1) };
  const stats = arena.stats();
  lease.release();
  fits.release();
  outside = 1024;
  expect({
    free,
    refused,
    overrun,
    stats: {
      exhausted: stats.exhausted,
      outsideBytes: stats.outsideBytes,
      peakOutsideBytes: stats.peakOutsideBytes,
    },
    released: { free: arena.freeBytes, allocated: arena.stats().allocatedBytes },
  }).toEqual({
    free: { free: 2048, blocks: 6144 },
    refused: null,
    overrun: { free: -1024, refused: null },
    stats: { exhausted: 2, outsideBytes: 3072, peakOutsideBytes: 3072 },
    released: { free: 7168, allocated: 0 },
  });
});
