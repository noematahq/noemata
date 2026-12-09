import { setTimeout as sleep } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RING_DEPTH, nativeWorkerBackend } from './native_worker_backend.ts';
import { WorkerPoolManager } from './worker_pool_manager.ts';
import type {
  WorkerPool,
  WorkerBackendServerOptions,
  WorkerResourceProvider,
  WorkerSubmission,
} from './worker_pool_backend.ts';
import type { WorkerChannel } from './worker_channel.ts';
import type { ThreadStatsSample } from './thread_stats_protocol.ts';

const filename = new URL('./testing/native_task.ts', import.meta.url);
const resourceEntry = new URL('./testing/native_resource_task.ts', import.meta.url);
const pools: { destroy(): Promise<void> }[] = [];
const lifetimes: AbortController[] = [];
/** How often the pool released each task that a fixture's `run` submitted, in submission order. */
const releases: number[] = [];

afterEach(async () => {
  lifetimes.splice(0).forEach((lifetime) => lifetime.abort());
  await Promise.all(pools.splice(0).map((pool) => pool.destroy()));
  // Every submission is released exactly once, whatever path settled its task.
  const released = releases.splice(0);
  expect(released).toEqual(released.map(() => 1));
});

function lifetime() {
  const controller = new AbortController();
  lifetimes.push(controller);
  return controller;
}

function fixture(
  settings: Partial<WorkerBackendServerOptions> = {},
  resources: WorkerResourceProvider | null = null,
) {
  const samples: ThreadStatsSample[] = [];
  const exits: number[] = [];
  const errors: Error[] = [];
  const states: ReturnType<WorkerPool['state']>[] = [];
  const discarded: unknown[] = [];
  const pool = nativeWorkerBackend({
    kind: 'sql',
    resources,
    min_threads: 0,
    max_threads: 1,
    max_queue: 2,
    idle_timeout_ms: 60_000,
    ...settings,
    onState: () => states.push(pool.state()),
    onError: (error) => errors.push(error),
    onThreadStats: (sample) => samples.push(sample),
    onThreadExit: (id) => exits.push(id),
  });
  pools.push(pool);
  const controller = lifetime();
  const run = (
    name: string,
    value: unknown = null,
    signal = controller.signal,
    transferList: ArrayBuffer[] = [],
    entry = filename,
    dispatch: WorkerSubmission['dispatch'] = null,
  ) => {
    const index = releases.push(0) - 1;
    return pool.run(value, {
      filename: entry.href,
      name,
      signal,
      transferList,
      release: () => releases[index]!++,
      decode: (output) => output,
      discard: (output) => discarded.push(output),
      dispatch,
    });
  };
  return { pool, run, samples, exits, errors, states, discarded };
}

function latch() {
  return { started: new SharedArrayBuffer(4), release: new SharedArrayBuffer(4) };
}

/** The thread ID a `block` task stored once it started, or 0 before then. */
function startedOn(input: ReturnType<typeof latch>): number {
  return Atomics.load(new Int32Array(input.started), 0);
}

function release(input: ReturnType<typeof latch>): void {
  Atomics.store(new Int32Array(input.release), 0, 1);
  Atomics.notify(new Int32Array(input.release), 0);
}

/** How many `tick` tasks ran against `counter`. */
function ticks(counter: SharedArrayBuffer): number {
  return Atomics.load(new Int32Array(counter), 0);
}

function threadOf(output: { value: unknown }): number {
  return (output.value as { threadId: number }).threadId;
}

/** The value an `identify` or `sleep` task echoed. */
function echoed(output: { value: unknown }): unknown {
  return (output.value as { value: unknown }).value;
}

/** Busy-waits without yielding to the event loop for `ms`, or until `done` returns true. */
function blockFor(ms: number, done: () => boolean = () => false): void {
  const deadline = performance.now() + ms;
  while (!done() && performance.now() < deadline) {
    // Keep this thread's event loop blocked.
  }
}

it('transfers buffers, reuses its worker and reports stats, timing and heap limits', async () => {
  const { pool, run, samples, exits } = fixture({
    max_old_generation_size_mb: 32,
    max_young_generation_size_mb: 8,
  });
  pool.register(filename);
  const bytes = new Uint8Array([1, 2]);
  const output = await run('transfer', bytes, undefined, [bytes.buffer]);
  const identity = await run('identify', 42);
  // The thread samples before its ready message and again within a second of work.
  await vi.waitFor(() => expect(samples).toHaveLength(2), { timeout: 3_000 });
  expect({
    bytes: [...(output.value as Uint8Array)],
    detached: bytes.byteLength,
    kinds: samples.map((sample) => sample.kind),
    threadIds: new Set(samples.map((sample) => sample.threadId)),
    cpuGrew:
      samples[1]!.cpu.user + samples[1]!.cpu.system > samples[0]!.cpu.user + samples[0]!.cpu.system,
  }).toEqual({
    bytes: [2, 2],
    detached: 0,
    kinds: ['sql', 'sql'],
    threadIds: new Set([samples[0]!.threadId]),
    cpuGrew: true,
  });
  expect(identity.value).toMatchObject({
    value: 42,
    threadId: samples[0]!.threadId,
    resourceLimits: { maxOldGenerationSizeMb: 32, maxYoungGenerationSizeMb: 8 },
  });
  expect(output.timing.runMs).toBeGreaterThanOrEqual(0);
  await pool.destroy();
  expect({ exits, state: pool.state() }).toEqual({
    exits: [samples[0]!.threadId],
    state: { idle: 0, threads: 0, queued: 0 },
  });
});

it('reduces committed new space with max_young_generation_size_mb', async () => {
  const MIB = 1024 * 1024;
  const limited = fixture({ max_young_generation_size_mb: 8 });
  const unlimited = fixture();
  const [limitedSize, unlimitedSize] = await Promise.all(
    [limited, unlimited].map(async ({ run }) => (await run('churnNewSpace')).value as number),
  );
  // On Node 24, new_space settled at 8 MiB with the limit and 64 MiB without
  // it. Allow twice the limit because a busy machine can delay the reduction
  // after the allocations.
  expect({
    limited: limitedSize <= 16 * MIB,
    unlimited: unlimitedSize > 32 * MIB,
  }).toEqual({ limited: true, unlimited: true });
});

it('rejects handler and cloning errors without retiring a healthy worker', async () => {
  const { run, exits, errors } = fixture();
  const before = await run('identify');
  await expect(run('fail')).rejects.toMatchObject({
    message: 'task failed',
    cause: { message: 'invalid input' },
  });
  await expect(run('uncloneable')).rejects.toThrow();
  await expect(run('missing')).rejects.toThrow('Unknown native worker handler');
  await expect(run('identify', () => 1)).rejects.toThrow();
  expect({ before: before.value, after: (await run('identify')).value, exits, errors }).toEqual({
    before: before.value,
    after: before.value,
    exits: [],
    errors: [],
  });
});

it('cancels queued work without detaching it and waits for a running worker to exit', async () => {
  const { run, pool, exits, states } = fixture();
  const work = latch();
  const active = lifetime();
  const first = run('block', work, active.signal);
  const firstRejected = expect(first).rejects.toMatchObject({ name: 'AbortError' });
  await vi.waitFor(() => expect(startedOn(work)).toBeGreaterThan(0));
  const queued = lifetime();
  const bytes = new Uint8Array([9]);
  const second = run('transfer', bytes, queued.signal, [bytes.buffer]);
  const secondRejected = expect(second).rejects.toMatchObject({ name: 'AbortError' });
  queued.abort();
  await secondRejected;
  expect(bytes.byteLength).toBe(1);
  const next = run('identify', 'next');
  active.abort();
  await firstRejected;
  expect(exits).toEqual([startedOn(work)]);
  expect((await next).value).toMatchObject({ value: 'next' });
  expect({
    state: pool.state(),
    maxThreads: Math.max(...states.map((state) => state.threads)),
  }).toEqual({ state: { idle: 1, threads: 1, queued: 0 }, maxThreads: 1 });
});

it('replaces a crashed worker and preserves queued work', async () => {
  const { run, errors, exits } = fixture();
  const first = await run('identify');
  const crash = run('crash');
  const rejected = expect(crash).rejects.toThrow('exited with code 1');
  const next = run('identify', 'replacement');
  await rejected;
  expect((await next).value).toMatchObject({ value: 'replacement' });
  expect({ exits, errors }).toEqual({
    exits: [threadOf(first)],
    errors: [],
  });
});

it('fails startup once and rejects queued work instead of respawning', async () => {
  const { run, errors, pool } = fixture({ min_threads: 1 });
  const entry = new URL('data:text/javascript,throw new Error("startup failed")');
  pool.register(entry);
  await expect(run('identify', null, undefined, [], entry)).rejects.toThrow('startup failed');
  await pool.destroy();
  expect({ errors: errors.map((error) => error.message), state: pool.state() }).toEqual({
    errors: ['startup failed'],
    state: { idle: 0, threads: 0, queued: 0 },
  });
});

it('bounds concurrent workers and queued tasks and awaits every exit at shutdown', async () => {
  const { run, pool, states, exits } = fixture({ max_threads: 2, max_queue: 1 });
  const inputs = [latch(), latch()];
  const work = inputs.map((input) => run('block', input));
  const rejected = work.map((pending) =>
    expect(pending).rejects.toMatchObject({ name: 'AbortError' }),
  );
  await vi.waitFor(() => expect(inputs.every((input) => startedOn(input) > 0)).toBe(true));
  const queued = run('identify');
  const queuedRejected = expect(queued).rejects.toMatchObject({ name: 'AbortError' });
  await expect(run('identify')).rejects.toThrow('queue is full');
  const closing = pool.destroy();
  expect(pool.destroy()).toBe(closing);
  expect(() => pool.register(filename)).toThrow('pool is closed');
  await expect(run('identify')).rejects.toMatchObject({ name: 'AbortError' });
  await closing;
  await Promise.all([...rejected, queuedRejected]);
  expect({
    state: pool.state(),
    maxThreads: Math.max(...states.map((state) => state.threads)),
    exits: exits.length,
  }).toEqual({ state: { idle: 0, threads: 0, queued: 0 }, maxThreads: 2, exits: 2 });
});

it('retires idle workers and recreates them on demand', async () => {
  const { run, pool, exits } = fixture({ idle_timeout_ms: 10 });
  await run('identify');
  await vi.waitFor(() => expect(pool.state().threads).toBe(0));
  await run('identify');
  expect({ exits: exits.length, state: pool.state() }).toEqual({
    exits: 1,
    state: { idle: 1, threads: 1, queued: 0 },
  });
});

it('keeps its configured minimum idle workers', async () => {
  const { pool } = fixture({ min_threads: 1, idle_timeout_ms: 0 });
  pool.register(filename);
  await vi.waitFor(() => expect(pool.state()).toEqual({ idle: 1, threads: 1, queued: 0 }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(pool.state()).toEqual({ idle: 1, threads: 1, queued: 0 });
});

it('rejects an already aborted task before creating a worker or transferring buffers', async () => {
  const { run, pool, samples } = fixture();
  const cancelled = lifetime();
  cancelled.abort();
  const bytes = new Uint8Array([9]);
  await expect(run('transfer', bytes, cancelled.signal, [bytes.buffer])).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect({ bytes: [...bytes], samples, state: pool.state() }).toEqual({
    bytes: [9],
    samples: [],
    state: { idle: 0, threads: 0, queued: 0 },
  });
});

it('replaces an idle worker to serve another registered module within the thread limit', async () => {
  const { run, pool, exits, states } = fixture();
  const other = new URL(filename);
  other.search = '?other';
  pool.register(filename);
  pool.register(other);
  const first = await run('identify', 'first');
  const second = await run('identify', 'second', undefined, [], other);
  const third = await run('identify', 'third');
  const ids = [first, second, third].map(threadOf);
  expect({
    ids: new Set(ids).size,
    exits,
    maxThreads: Math.max(...states.map((state) => state.threads)),
  }).toEqual({ ids: 3, exits: ids.slice(0, 2), maxThreads: 1 });
});

it('keeps admission ahead of encoding and drains admitted work on close', async () => {
  const owner = lifetime();
  const manager = new WorkerPoolManager(
    { enabled: true, kinds: { sql: { max_threads: 1, max_queue: 0 } } },
    { backend: nativeWorkerBackend, signal: owner.signal, resources: () => null },
  );
  pools.push(manager);
  const encoded: number[] = [];
  const task = manager.register('sql', {
    filename,
    name: 'block',
    failureMode: 'reject',
    inline: () => {
      throw new Error('Unexpected inline execution');
    },
    encode: (input: ReturnType<typeof latch> & { index: number }) => {
      encoded.push(input.index);
      return { value: input, transferList: [], release: null };
    },
    decode: (value: number) => value,
    dispatch: null,
    discard: () => {},
  });
  const firstInput = latch();
  const first = task.run({ ...firstInput, index: 1 }, { signal: owner.signal, whenFull: 'wait' });
  await vi.waitFor(() => expect(startedOn(firstInput)).toBeGreaterThan(0));
  const cancelled = lifetime();
  const second = task.run({ ...latch(), index: 2 }, { signal: cancelled.signal, whenFull: 'wait' });
  const rejected = expect(second).rejects.toMatchObject({ name: 'AbortError' });
  cancelled.abort();
  await rejected;
  expect(encoded).toEqual([1]);
  const nextInput = latch();
  release(nextInput);
  const next = task.run({ ...nextInput, index: 3 }, { signal: owner.signal, whenFull: 'wait' });
  const closing = manager.close();
  release(firstInput);
  expect(await next).toBe(await first);
  await closing;
  expect(encoded).toEqual([1, 3]);
});

it.each(['exitWhenIdle', 'throwWhenIdle'])(
  'fails the pool once when an idle worker stops (%s)',
  async (name) => {
    const { run, errors, exits, pool } = fixture();
    await run(name);
    await vi.waitFor(() => expect(exits).toHaveLength(1));
    await expect(run('identify')).rejects.toMatchObject({ name: 'AbortError' });
    expect({ errors: errors.map((error) => error.message), state: pool.state() }).toEqual({
      errors: [name === 'exitWhenIdle' ? 'Native worker exited with code 1' : 'idle failure'],
      state: { idle: 0, threads: 0, queued: 0 },
    });
  },
);

describe.each([2, 4])('with max_threads %i', (maxThreads) => {
  it('runs one task per thread and queues the rest in a busy ring', async () => {
    const { run, pool, states, exits } = fixture({ max_threads: maxThreads, max_queue: 2 });
    const inputs = Array.from({ length: maxThreads }, latch);
    const running = inputs.map((input) => run('block', input));
    await vi.waitFor(() => expect(inputs.every((input) => startedOn(input) > 0)).toBe(true));
    const threads = new Set(inputs.map(startedOn));
    const queued = run('identify', 'queued');
    expect(pool.state()).toEqual({ idle: 0, threads: maxThreads, queued: 1 });
    inputs.forEach(release);
    const threadId = threadOf(await queued);
    expect(threads).toContain(threadId);
    expect((await Promise.all(running)).map((output) => output.value)).toEqual([...threads]);
    expect({
      threads: threads.size,
      maxThreads: Math.max(...states.map((state) => state.threads)),
      exits,
      state: pool.state(),
    }).toEqual({
      threads: maxThreads,
      maxThreads,
      exits: [],
      state: { idle: maxThreads, threads: maxThreads, queued: 0 },
    });
  });

  it('cancels a queued task without stopping a thread', async () => {
    const { run, pool, exits } = fixture({ max_threads: maxThreads, max_queue: 2 });
    const inputs = Array.from({ length: maxThreads }, latch);
    const running = inputs.map((input) => run('block', input));
    await vi.waitFor(() => expect(inputs.every((input) => startedOn(input) > 0)).toBe(true));
    const cancelled = lifetime();
    const queued = run('identify', 'cancelled', cancelled.signal);
    const rejected = expect(queued).rejects.toMatchObject({ name: 'AbortError' });
    cancelled.abort();
    await rejected;
    inputs.forEach(release);
    await Promise.all(running);
    expect({ exits, state: pool.state() }).toEqual({
      exits: [],
      state: { idle: maxThreads, threads: maxThreads, queued: 0 },
    });
  });

  it('replaces only the thread of a cancelled running task', async () => {
    const { run, pool, exits, states } = fixture({ max_threads: maxThreads, max_queue: 2 });
    const inputs = Array.from({ length: maxThreads }, latch);
    const cancelled = lifetime();
    const running = inputs.map((input, index) =>
      run('block', input, index === 0 ? cancelled.signal : undefined),
    );
    const rejected = expect(running[0]).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(inputs.every((input) => startedOn(input) > 0)).toBe(true));
    cancelled.abort();
    // The terminating thread frees capacity, so the task waits for a replacement.
    const queued = run('identify', 'replacement');
    await rejected;
    const replacement = await queued;
    inputs.slice(1).forEach(release);
    await Promise.all(running.slice(1));
    const survivors = inputs.slice(1).map(startedOn);
    expect({
      exits,
      replacementIsNew: !inputs.map(startedOn).includes(threadOf(replacement)),
      survivorsKept: survivors.every((id) => !exits.includes(id)),
      maxThreads: Math.max(...states.map((state) => state.threads)),
      state: pool.state(),
    }).toEqual({
      exits: [startedOn(inputs[0]!)],
      replacementIsNew: true,
      survivorsKept: true,
      maxThreads,
      state: { idle: maxThreads, threads: maxThreads, queued: 0 },
    });
  });
});

describe('request rings', () => {
  it('completes asynchronous tasks in submission order through one worker', async () => {
    const { run, exits } = fixture({ max_queue: 16 });
    const order: number[] = [];
    const outputs = await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        run('sleep', { delay: index % 2 === 0 ? 2 : 0, value: index }).then((output) => {
          order.push(index);
          return output;
        }),
      ),
    );
    expect({
      order,
      threads: new Set(outputs.map(threadOf)).size,
      values: outputs.map(echoed),
      exits,
    }).toEqual({
      order: Array.from({ length: 12 }, (_, index) => index),
      threads: 1,
      values: Array.from({ length: 12 }, (_, index) => index),
      exits: [],
    });
  });

  it('holds RING_DEPTH tasks in a busy worker ring and the rest in the pool queue', async () => {
    const { run, pool } = fixture({ max_queue: RING_DEPTH * 2 });
    const work = latch();
    const first = run('block', work);
    await vi.waitFor(() => expect(startedOn(work)).toBeGreaterThan(0));
    const counter = new SharedArrayBuffer(4);
    const waiting = Array.from({ length: RING_DEPTH + 2 }, () => run('tick', counter));
    expect(pool.state()).toEqual({ idle: 0, threads: 1, queued: RING_DEPTH + 2 });
    release(work);
    // The worker runs the tasks in its ring while this thread blocks; the
    // tasks in the pool queue wait for this thread's event loop.
    blockFor(5_000, () => ticks(counter) >= RING_DEPTH - 1);
    // Gives the worker time to run tasks outside its ring.
    blockFor(50);
    expect(ticks(counter)).toBe(RING_DEPTH - 1);
    expect((await Promise.all(waiting)).map((output) => output.value)).toEqual(
      Array.from({ length: RING_DEPTH + 2 }, (_, index) => index + 1),
    );
    expect((await first).value).toBe(startedOn(work));
  });

  it('prefers an idle worker and then the busy ring with the fewest tasks', async () => {
    const { run, pool } = fixture({ min_threads: 2, max_threads: 2, max_queue: 8 });
    pool.register(filename);
    await vi.waitFor(() => expect(pool.state()).toEqual({ idle: 2, threads: 2, queued: 0 }));
    const inputs = [latch(), latch()];
    const first = run('block', inputs[0]);
    await vi.waitFor(() => expect(startedOn(inputs[0]!)).toBeGreaterThan(0));
    const free = await run('identify', 'free');
    expect(threadOf(free)).not.toBe(startedOn(inputs[0]!));
    const second = run('block', inputs[1]);
    await vi.waitFor(() => expect(startedOn(inputs[1]!)).toBeGreaterThan(0));
    const counter = new SharedArrayBuffer(4);
    const waiting = [run('tick', counter), run('tick', counter)];
    expect(pool.state()).toEqual({ idle: 0, threads: 2, queued: 2 });
    release(inputs[0]!);
    // The released worker runs only the task in its own ring while this thread
    // blocks; moving the other task needs this thread.
    blockFor(100);
    expect(ticks(counter)).toBe(1);
    release(inputs[1]!);
    await Promise.all([first, second, ...waiting]);
    expect(ticks(counter)).toBe(2);
  });

  it('moves tasks waiting behind a running task to a worker that becomes idle', async () => {
    const { run, pool, exits } = fixture({ min_threads: 2, max_threads: 2, max_queue: 8 });
    pool.register(filename);
    await vi.waitFor(() => expect(pool.state()).toEqual({ idle: 2, threads: 2, queued: 0 }));
    const inputs = [latch(), latch()];
    const running = inputs.map((input) => run('block', input));
    await vi.waitFor(() => expect(inputs.every((input) => startedOn(input) > 0)).toBe(true));
    const waiting = ['a', 'b', 'c'].map((value) => run('identify', value));
    release(inputs[1]!);
    const outputs = await Promise.all(waiting);
    // The moved tasks are released once, after they finish; the blocked task is not released.
    expect({
      threads: outputs.map(threadOf),
      exits,
      releases,
    }).toEqual({
      threads: Array.from({ length: 3 }, () => startedOn(inputs[1]!)),
      exits: [],
      releases: [0, 1, 1, 1, 1],
    });
    release(inputs[0]!);
    await Promise.all(running);
  });

  it('skips cancelled tasks waiting in a ring without stopping their worker', async () => {
    const { run, pool, exits } = fixture({ max_queue: 8 });
    const work = latch();
    const first = run('block', work);
    await vi.waitFor(() => expect(startedOn(work)).toBeGreaterThan(0));
    const counter = new SharedArrayBuffer(4);
    const rejected: Promise<void>[] = [];
    // More cancellations than the ring holds, while the first task runs.
    for (let index = 0; index < RING_DEPTH * 3; index++) {
      const cancelled = lifetime();
      rejected.push(
        expect(run('tick', counter, cancelled.signal)).rejects.toMatchObject({
          name: 'AbortError',
        }),
      );
      cancelled.abort();
    }
    await Promise.all(rejected);
    const after = run('tick', counter);
    expect(pool.state()).toEqual({ idle: 0, threads: 1, queued: 1 });
    release(work);
    expect({
      first: (await first).value,
      after: (await after).value,
      again: (await run('tick', counter)).value,
      exits,
    }).toEqual({ first: startedOn(work), after: 1, again: 2, exits: [] });
  });

  it('resubmits the tasks behind a cancelled running task to a replacement worker', async () => {
    const { run, exits, errors } = fixture({ max_queue: 8 });
    const work = latch();
    const active = lifetime();
    const first = run('block', work, active.signal);
    const rejected = expect(first).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(startedOn(work)).toBeGreaterThan(0));
    const waiting = ['a', 'b', 'c'].map((value) => run('identify', value));
    active.abort();
    await rejected;
    const outputs = await Promise.all(waiting);
    const replacement = threadOf(outputs[0]!);
    expect({
      values: outputs.map(echoed),
      threads: outputs.map(threadOf),
      replaced: replacement !== startedOn(work),
      exits,
      errors,
    }).toEqual({
      values: ['a', 'b', 'c'],
      threads: [replacement, replacement, replacement],
      replaced: true,
      exits: [startedOn(work)],
      errors: [],
    });
  });

  it('rejects the task of a crashed worker and resubmits the tasks behind it', async () => {
    const { run, exits, errors } = fixture({ max_queue: 8 });
    const first = threadOf(await run('identify'));
    const crash = run('crash');
    const waiting = ['a', 'b'].map((value) => run('identify', value));
    await expect(crash).rejects.toThrow('exited with code 1');
    const outputs = await Promise.all(waiting);
    expect({
      values: outputs.map(echoed),
      replaced: outputs.every((output) => threadOf(output) !== first),
      exits,
      errors,
    }).toEqual({ values: ['a', 'b'], replaced: true, exits: [first], errors: [] });
  });

  it('keeps a task that transfers buffers out of a busy ring', async () => {
    const { run, pool } = fixture({ max_queue: 8 });
    const work = latch();
    const active = lifetime();
    const first = run('block', work, active.signal);
    const rejected = expect(first).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(startedOn(work)).toBeGreaterThan(0));
    const bytes = new Uint8Array([9]);
    const transfer = run('transfer', bytes, undefined, [bytes.buffer]);
    expect({ attached: bytes.byteLength, state: pool.state() }).toEqual({
      attached: 1,
      state: { idle: 0, threads: 1, queued: 1 },
    });
    active.abort();
    await rejected;
    expect([...((await transfer).value as Uint8Array)]).toEqual([10]);
    expect(bytes.byteLength).toBe(0);
  });

  it('reports a thread sample after a burst and none while idle', async () => {
    const { run, samples } = fixture({ max_queue: 8 });
    await run('identify');
    await vi.waitFor(() => expect(samples).toHaveLength(2), { timeout: 3_000 });
    const counter = new SharedArrayBuffer(4);
    await Promise.all(Array.from({ length: 8 }, () => run('tick', counter)));
    await vi.waitFor(() => expect(samples).toHaveLength(3), { timeout: 3_000 });
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    const cpu = samples.map((sample) => sample.cpu.user + sample.cpu.system);
    expect({ samples: samples.length, grew: cpu[2]! > cpu[1]! }).toEqual({
      samples: 3,
      grew: true,
    });
  });

  it('reports the buffer bytes a thread allocated, with shared buffers outside external memory', async () => {
    const { run, samples } = fixture();
    await run('identify');
    await vi.waitFor(() => expect(samples).toHaveLength(2), { timeout: 3_000 });
    const MIB = 1024 * 1024;
    await run('retain', { arrayBuffer: 8 * MIB, sharedArrayBuffer: 16 * MIB });
    await vi.waitFor(() => expect(samples).toHaveLength(3), { timeout: 3_000 });
    const before = samples[1]!.memory;
    const after = samples[2]!.memory;
    // Other thread allocations can decrease between samples.
    const margin = MIB;
    // External memory includes the 8 MiB ArrayBuffer and excludes the 16 MiB SharedArrayBuffer.
    expect({
      arrayBuffersGrew: after.arrayBuffers - before.arrayBuffers >= 24 * MIB - margin,
      externalGrew: after.external - before.external >= 8 * MIB - margin,
      externalExcludesShared: after.external - before.external < 16 * MIB,
    }).toEqual({ arrayBuffersGrew: true, externalGrew: true, externalExcludesShared: true });
  });

  it('reports idle, running, ring and queued tasks in its state', async () => {
    const { run, pool, states } = fixture({ max_queue: 8 });
    await run('identify');
    expect(states.at(-1)).toEqual({ idle: 1, threads: 1, queued: 0 });
    const work = latch();
    const first = run('block', work);
    expect(states.at(-1)).toEqual({ idle: 0, threads: 1, queued: 0 });
    // RING_DEPTH - 1 tasks enter the ring and one waits in the pool queue.
    const waiting = Array.from({ length: RING_DEPTH }, () => run('identify'));
    expect(states.at(-1)).toEqual({ idle: 0, threads: 1, queued: RING_DEPTH });
    release(work);
    await Promise.all([first, ...waiting]);
    expect({ last: states.at(-1), state: pool.state() }).toEqual({
      last: { idle: 1, threads: 1, queued: 0 },
      state: { idle: 1, threads: 1, queued: 0 },
    });
  });

  it('settles running, ring and queued tasks on destroy', async () => {
    const { run, pool, exits } = fixture({ max_queue: 8 });
    const work = latch();
    const running = run('block', work);
    await vi.waitFor(() => expect(startedOn(work)).toBeGreaterThan(0));
    const ring = run('identify', 'ring');
    const bytes = new Uint8Array([9]);
    const queued = run('transfer', bytes, undefined, [bytes.buffer]);
    expect(pool.state()).toEqual({ idle: 0, threads: 1, queued: 2 });
    const outcomes = Promise.allSettled([running, ring, queued]);
    await pool.destroy();
    expect({
      outcomes: (await outcomes).map((outcome) =>
        outcome.status === 'rejected' ? (outcome.reason as Error).name : outcome.status,
      ),
      exits: exits.length,
      attached: bytes.byteLength,
      state: pool.state(),
    }).toEqual({
      outcomes: ['AbortError', 'AbortError', 'AbortError'],
      exits: 1,
      attached: 1,
      state: { idle: 0, threads: 0, queued: 0 },
    });
  });
});

describe('task release', () => {
  it('releases a cancelled running task after its worker exits', async () => {
    const { pool, exits } = fixture();
    const work = latch();
    const active = lifetime();
    const threadsAtRelease: number[] = [];
    const running = pool.run(work, {
      filename: filename.href,
      name: 'block',
      signal: active.signal,
      transferList: [],
      release: () => threadsAtRelease.push(pool.state().threads),
      decode: (output) => output,
      dispatch: null,
      discard: () => {},
    });
    const rejected = expect(running).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(startedOn(work)).toBeGreaterThan(0));
    active.abort();
    expect(threadsAtRelease).toEqual([]);
    await rejected;
    expect({ threadsAtRelease, exits }).toEqual({
      threadsAtRelease: [0],
      exits: [startedOn(work)],
    });
  });

  it('releases a task whose result arrives after it was cancelled', async () => {
    const { run, exits } = fixture();
    await run('identify');
    const counter = new SharedArrayBuffer(4);
    const cancelled = lifetime();
    const pending = run('tick', counter, cancelled.signal);
    const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    // The worker finishes the task before this thread drains its completion.
    blockFor(5_000, () => ticks(counter) === 1);
    blockFor(20);
    cancelled.abort();
    await rejected;
    expect({ ticks: ticks(counter), releases, exits }).toEqual({
      ticks: 1,
      releases: [1, 1],
      exits: [],
    });
  });
});

describe('thread resources', () => {
  interface ResourceRecord {
    id: number;
    disposed: number;
    /** Resources not yet disposed when this record was created. */
    live: number;
    /** The pool's thread count when the resources were disposed. */
    threads: number | null;
  }

  /** Numbered resources whose disposal records the pool's thread count. */
  function resourceProvider() {
    const created: ResourceRecord[] = [];
    const options = { data: (id: number): unknown => ({ id }), pool: null as WorkerPool | null };
    const provider: WorkerResourceProvider = () => {
      const record: ResourceRecord = {
        id: created.length,
        disposed: 0,
        live: created.filter((existing) => existing.disposed === 0).length,
        threads: null,
      };
      created.push(record);
      return {
        data: options.data(record.id),
        dispose: () => {
          record.disposed++;
          record.threads = options.pool?.state().threads ?? null;
        },
      };
    };
    return { created, options, provider };
  }

  function resourceFixture(settings: Partial<WorkerBackendServerOptions> = {}) {
    const { created, options, provider } = resourceProvider();
    const base = fixture(settings, provider);
    options.pool = base.pool;
    const run = (
      name: string,
      value: unknown = null,
      signal?: AbortSignal,
      entry = resourceEntry,
    ) => base.run(name, value, signal, [], entry);
    return { ...base, run, created, options };
  }

  function resourcesOf(output: { value: unknown }): unknown {
    return (output.value as { resources: unknown }).resources;
  }

  it('hands each thread its data and disposes it once after idle retirement', async () => {
    const { run, pool, created, exits } = resourceFixture({ idle_timeout_ms: 10 });
    const first = await run('resources');
    await vi.waitFor(() => expect(pool.state().threads).toBe(0));
    const second = await run('resources');
    expect({ values: [first, second].map(resourcesOf), created, exits: exits.length }).toEqual({
      values: [{ id: 0 }, { id: 1 }],
      created: [
        { id: 0, disposed: 1, live: 0, threads: 0 },
        { id: 1, disposed: 0, live: 0, threads: null },
      ],
      exits: 1,
    });
  });

  it('disposes the thread of a cancelled running task before starting its replacement', async () => {
    const { run, created } = resourceFixture({ max_queue: 4 });
    const work = latch();
    const active = lifetime();
    const first = run('block', work, active.signal);
    const rejected = expect(first).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(startedOn(work)).toBeGreaterThan(0));
    const next = run('resources');
    active.abort();
    await rejected;
    expect({ next: resourcesOf(await next), created }).toEqual({
      next: { id: 1 },
      created: [
        { id: 0, disposed: 1, live: 0, threads: 0 },
        { id: 1, disposed: 0, live: 0, threads: null },
      ],
    });
  });

  it('disposes the thread of a crashed task', async () => {
    const { run, created, errors } = resourceFixture();
    await expect(run('crash')).rejects.toThrow('exited with code 1');
    expect(resourcesOf(await run('resources'))).toEqual({ id: 1 });
    expect({ disposed: created.map((record) => record.disposed), errors }).toEqual({
      disposed: [1, 0],
      errors: [],
    });
  });

  it.each([
    {
      failure: 'the entry module throws',
      entry: new URL('data:text/javascript,throw new Error("startup failed")'),
      data: (id: number): unknown => ({ id }),
      message: 'startup failed',
    },
    {
      failure: 'the handler factory throws',
      entry: resourceEntry,
      data: (): unknown => 'reject',
      message: 'resources rejected',
    },
  ])('disposes a thread whose startup fails because $failure', async ({ entry, data, message }) => {
    const { run, pool, created, errors, options } = resourceFixture();
    options.data = data;
    await expect(run('resources', null, undefined, entry)).rejects.toThrow(message);
    // The failure rejects the task before the thread exits; closing waits for the exit.
    await pool.destroy();
    expect({ created, errors: errors.map((error) => error.message) }).toEqual({
      created: [{ id: 0, disposed: 1, live: 0, threads: 0 }],
      errors: [message],
    });
  });

  it('disposes resources at once when the thread cannot be created', async () => {
    const { run, created, errors, options } = resourceFixture();
    options.data = () => () => undefined;
    await expect(run('resources')).rejects.toThrow();
    expect({ created, errors: errors.map((error) => error.name) }).toEqual({
      created: [{ id: 0, disposed: 1, live: 0, threads: 0 }],
      errors: ['DataCloneError'],
    });
  });

  it('disposes every thread before the pool finishes closing', async () => {
    const { pool, created } = resourceFixture({ min_threads: 2, max_threads: 2 });
    pool.register(resourceEntry);
    await vi.waitFor(() => expect(pool.state().idle).toBe(2));
    await pool.destroy();
    expect(created.map((record) => record.disposed)).toEqual([1, 1]);
  });

  it('gives resources to the kinds the manager selects and disposes them before closing', async () => {
    const { created, provider } = resourceProvider();
    const owner = lifetime();
    const selected: string[] = [];
    const manager = new WorkerPoolManager(
      { enabled: true, kinds: { sql: { max_threads: 1 }, telemetry: { max_threads: 1 } } },
      {
        backend: nativeWorkerBackend,
        signal: owner.signal,
        resources: (kind) => {
          selected.push(kind);
          return kind === 'sql' ? provider : null;
        },
      },
    );
    pools.push(manager);
    const register = (kind: string) =>
      manager.register(kind, {
        filename: resourceEntry,
        name: 'resources',
        failureMode: 'reject',
        inline: () => {
          throw new Error('Unexpected inline execution');
        },
        encode: () => ({ value: null, transferList: [], release: null }),
        decode: (value: { resources: unknown }) => value.resources,
        dispatch: null,
        discard: () => {},
      });
    const values = await Promise.all(
      ['sql', 'telemetry'].map((kind) => register(kind).run(undefined, { signal: owner.signal })),
    );
    await manager.close();
    expect({ values, selected, disposed: created.map((record) => record.disposed) }).toEqual({
      values: [{ id: 0 }, null],
      selected: ['sql', 'telemetry'],
      disposed: [1],
    });
  });
});

it('discards a result that arrives after its task was cancelled', async () => {
  const { pool, run, discarded } = fixture();
  pool.register(filename);
  await run('identify');
  const flag = new SharedArrayBuffer(4);
  const cancel = lifetime();
  const running = run('flagAfterReturn', { flag, value: 'late' }, cancel.signal);
  // The worker sets the flag after it published the completion, while this thread stays blocked.
  expect(Atomics.wait(new Int32Array(flag), 0, 0, 5_000)).toBe('ok');
  cancel.abort();
  await expect(running).rejects.toMatchObject({ name: 'AbortError' });
  expect(discarded).toEqual(['late']);
  // A result that settles its task is decoded, so it is not discarded.
  expect(echoed(await run('identify', 'kept'))).toBe('kept');
  expect(discarded).toEqual(['late']);
});

describe('worker channels', () => {
  /** A log that `append` tasks and controls write: word 0 counts the values after it. */
  function log() {
    return new SharedArrayBuffer(4 * 64);
  }

  function logged(buffer: SharedArrayBuffer): number[] {
    const words = new Int32Array(buffer);
    return [...words.subarray(1, 1 + Atomics.load(words, 0))];
  }

  /** A dispatch that records the channel of each start under `name`. */
  function recorder() {
    const starts: [string, WorkerChannel][] = [];
    return {
      starts,
      dispatch: (name: string) => (worker: WorkerChannel) => {
        starts.push([name, worker]);
      },
    };
  }

  it('runs a control before every later task and wakes an idle worker for it', async () => {
    const { run, pool } = fixture();
    pool.register(filename);
    const buffer = log();
    let channel!: WorkerChannel;
    await run('append', { log: buffer, value: 1 }, undefined, [], filename, (worker) => {
      channel = worker;
    });
    // The idle thread has left its blocking wait and waits from its event loop.
    await sleep(150);
    const ref = vi.spyOn(Worker.prototype, 'ref');
    const set = vi.spyOn(globalThis, 'setTimeout');
    const cleared = vi.spyOn(globalThis, 'clearTimeout');
    channel.post('append', { log: buffer, value: 2 }, []);
    await vi.waitFor(() => expect(logged(buffer)).toEqual([1, 2]));
    await sleep(0);
    const calls = {
      ref: ref.mock.calls.length,
      set: set.mock.calls.length,
      cleared: cleared.mock.calls.length,
    };
    vi.restoreAllMocks();
    await run('append', { log: buffer, value: 4 }, undefined, [], filename, (worker) =>
      worker.post('append', { log: buffer, value: 3 }, []),
    );
    expect({ calls, logged: logged(buffer), state: pool.state() }).toEqual({
      calls: { ref: 0, set: 0, cleared: 0 },
      logged: [1, 2, 3, 4],
      state: { idle: 1, threads: 1, queued: 0 },
    });
  });

  it('keeps controls posted to a full ring in order ahead of later tasks', async () => {
    const { run, exits, errors } = fixture({ max_queue: 8 });
    const buffer = log();
    const work = latch();
    let channel!: WorkerChannel;
    const first = run('block', work, undefined, [], filename, (worker) => {
      channel = worker;
    });
    await vi.waitFor(() => expect(startedOn(work)).toBeGreaterThan(0));
    const queued = [10, 11].map((value) => run('append', { log: buffer, value }));
    // More controls than the ring has free records.
    for (let value = 20; value < 40; value++) {
      channel.post('append', { log: buffer, value }, []);
    }
    const later = run('append', { log: buffer, value: 50 });
    release(work);
    const outputs = await Promise.all([first, ...queued, later]);
    expect({
      logged: logged(buffer),
      threads: outputs.map((output) => output.value === startedOn(work)),
      exits,
      errors,
      aborted: channel.signal.aborted,
    }).toEqual({
      logged: [10, 11, ...Array.from({ length: 20 }, (_, index) => 20 + index), 50],
      threads: [true, true, true, true],
      exits: [],
      errors: [],
      aborted: false,
    });
  });

  it('dispatches a task again with the worker that takes it from a busy ring', async () => {
    const { run, pool } = fixture({ min_threads: 2, max_threads: 2, max_queue: 8 });
    pool.register(filename);
    await vi.waitFor(() => expect(pool.state()).toEqual({ idle: 2, threads: 2, queued: 0 }));
    const { starts, dispatch } = recorder();
    const inputs = [latch(), latch()];
    const running = inputs.map((input, index) =>
      run('block', input, undefined, [], filename, dispatch(`block${index}`)),
    );
    await vi.waitFor(() => expect(inputs.every((input) => startedOn(input) > 0)).toBe(true));
    const waiting = ['a', 'b', 'c'].map((value) =>
      run('identify', value, undefined, [], filename, dispatch(value)),
    );
    release(inputs[1]!);
    const outputs = await Promise.all(waiting);
    release(inputs[0]!);
    await Promise.all(running);
    const threads = new Map(
      starts.flatMap(([name, worker]) =>
        name.startsWith('block') ? [[worker, startedOn(inputs[Number(name.at(-1))]!)]] : [],
      ),
    );
    expect({
      starts: starts.map(([name, worker]) => [name, threads.get(worker)]),
      ran: outputs.map(threadOf),
    }).toEqual({
      starts: [
        ['block0', startedOn(inputs[0]!)],
        ['block1', startedOn(inputs[1]!)],
        ['a', startedOn(inputs[0]!)],
        ['b', startedOn(inputs[1]!)],
        ['c', startedOn(inputs[0]!)],
        ['c', startedOn(inputs[1]!)],
        ['a', startedOn(inputs[1]!)],
      ],
      ran: Array.from({ length: 3 }, () => startedOn(inputs[1]!)),
    });
  });

  it('dispatches reclaimed tasks to the replacement and aborts the stopped worker', async () => {
    const { run } = fixture({ max_queue: 8 });
    const { starts, dispatch } = recorder();
    const work = latch();
    const active = lifetime();
    const first = run('block', work, active.signal, [], filename, dispatch('block'));
    const rejected = expect(first).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(startedOn(work)).toBeGreaterThan(0));
    const waiting = ['a', 'b'].map((value) =>
      run('identify', value, undefined, [], filename, dispatch(value)),
    );
    active.abort();
    await rejected;
    await Promise.all(waiting);
    const [stopped, replacement] = [starts[0]![1], starts.at(-1)![1]];
    expect({
      starts: starts.map(([name, worker]) => [
        name,
        worker === stopped ? 'stopped' : 'replacement',
      ]),
      aborted: [stopped.signal.aborted, replacement.signal.aborted],
      reason: stopped.signal.reason,
    }).toEqual({
      starts: [
        ['block', 'stopped'],
        ['a', 'stopped'],
        ['b', 'stopped'],
        ['a', 'replacement'],
        ['b', 'replacement'],
      ],
      aborted: [true, false],
      reason: expect.objectContaining({ name: 'AbortError' }),
    });
  });

  it('aborts the signal when the thread exits and when the pool closes', async () => {
    const { run, pool, exits } = fixture({ max_threads: 2 });
    const { starts, dispatch } = recorder();
    await expect(run('crash', null, undefined, [], filename, dispatch('crash'))).rejects.toThrow(
      'exited with code 1',
    );
    await run('identify', null, undefined, [], filename, dispatch('identify'));
    const afterExit = starts.map(([, worker]) => worker.signal.aborted);
    await pool.destroy();
    expect({
      afterExit,
      afterClose: starts.map(([, worker]) => worker.signal.aborted),
      exits: exits.length,
    }).toEqual({ afterExit: [true, false], afterClose: [true, true], exits: 2 });
  });

  it('rejects only the task whose dispatch throws and keeps its worker', async () => {
    const { run, exits, errors } = fixture();
    const failure = new Error('dispatch failed');
    const bytes = new Uint8Array([1]);
    await expect(
      run('transfer', bytes, undefined, [bytes.buffer], filename, () => {
        throw failure;
      }),
    ).rejects.toBe(failure);
    const first = await run('identify', 1);
    const second = await run('identify', 2);
    expect({
      detached: bytes.byteLength,
      same: threadOf(first) === threadOf(second),
      exits,
      errors,
    }).toEqual({ detached: 1, same: true, exits: [], errors: [] });
  });

  it('rejects each task whose own dispatch posted a control that throws, and runs a task behind them on another worker', async () => {
    const { run, exits, errors } = fixture({ max_queue: 8 });
    const failing = (worker: WorkerChannel) => worker.post('fail', null, []);
    const outcomes = [1, 2, 3].map((value) =>
      run('identify', value, undefined, [], filename, failing).then(
        () => 'resolved',
        (error: unknown) => (error as Error).message,
      ),
    );
    const other = await run('identify', 'other');
    expect({
      outcomes: await Promise.all(outcomes),
      other: echoed(other),
      replaced: exits.length,
      elsewhere: !exits.includes(threadOf(other)),
      errors,
    }).toEqual({
      outcomes: ['control failed', 'control failed', 'control failed'],
      other: 'other',
      replaced: 3,
      elsewhere: true,
      errors: [],
    });
  });

  it('replaces only the worker whose control throws and starts its unstarted tasks elsewhere', async () => {
    const { run, exits, errors } = fixture({ max_queue: 8 });
    const buffer = log();
    const work = latch();
    let channel!: WorkerChannel;
    const first = run('block', work, undefined, [], filename, (worker) => {
      channel = worker;
    });
    await vi.waitFor(() => expect(startedOn(work)).toBeGreaterThan(0));
    const before = run('append', { log: buffer, value: 1 });
    channel.post('fail', null, []);
    const after = run('append', { log: buffer, value: 2 });
    release(work);
    const outputs = await Promise.all([first, before, after]);
    expect({
      threads: outputs.map((output) => output.value === startedOn(work)),
      logged: logged(buffer),
      exits,
      errors,
      reason: channel.signal.reason,
    }).toEqual({
      threads: [true, true, false],
      logged: [1, 2],
      exits: [startedOn(work)],
      errors: [],
      reason: expect.objectContaining({ message: 'control failed' }),
    });
  });
});
