import { getEventListeners } from 'node:events';
import { setTimeout } from 'node:timers/promises';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { nativeWorkerBackend } from '@noemata/workers/native_worker_backend.ts';
import { WorkerPoolManager } from './worker_pool_manager.ts';
import { WorkerPoolError } from './worker_pool_error.ts';
import type { WorkerPool, WorkerPoolBackend } from './worker_pool_backend.ts';
import { identifyTask } from './testing/identify_task.ts';

const filename = new URL('./testing/task.ts', import.meta.url);
const managers: WorkerPoolManager[] = [];
const owner = new AbortController();

afterAll(() => owner.abort());

afterEach(async () => {
  await Promise.all(managers.splice(0).map((manager) => manager.destroy()));
});

function manager(enabled: boolean, maxQueue = 64) {
  const result = new WorkerPoolManager(
    {
      enabled,
      kinds: { cpu: { max_threads: 1, max_queue: maxQueue } },
    },
    { backend: nativeWorkerBackend, signal: owner.signal, resources: () => null },
  );
  managers.push(result);
  return result;
}

function task(pool: WorkerPoolManager) {
  return pool.register('cpu', {
    filename,
    name: 'identify',
    inline: identifyTask,
    encode: (input: { delay: number; fail?: boolean }) => ({
      value: input,
      transferList: [],
      release: null,
    }),
    decode: (output: Awaited<ReturnType<typeof identifyTask>>) => output,
    dispatch: null,
    discard: () => {},
  });
}

describe.each([false, true])('workers enabled: %s', (enabled) => {
  it('runs tasks and drains on close', async () => {
    const pool = manager(enabled);
    const run = task(pool);
    const pending = run.run({ delay: 10 }, { signal: owner.signal });
    const closing = pool.close();
    expect((await pending).isMainThread).toBe(!enabled);
    await closing;
    await expect(run.run({ delay: 0 }, { signal: owner.signal })).rejects.toThrow(WorkerPoolError);
  });

  it('propagates errors and remains usable', async () => {
    const run = task(manager(enabled));
    await expect(run.run({ delay: 0, fail: true }, { signal: owner.signal })).rejects.toThrow(
      'task failed',
    );
    expect((await run.run({ delay: 0 }, { signal: owner.signal })).isMainThread).toBe(!enabled);
  });

  it('rejects already cancelled work before encoding', async () => {
    const run = task(manager(enabled));
    await expect(run.run({ delay: 0 }, { signal: AbortSignal.abort() })).rejects.toMatchObject({
      name: 'AbortError',
    });
  });

  it('bounds accepted work', async () => {
    const pool = manager(enabled, 1);
    const run = task(pool);
    const options = { signal: owner.signal };
    const accepted = [run.run({ delay: 10 }, options), run.run({ delay: 10 }, options)];
    expect(run.full).toBe(true);
    await expect(run.run({ delay: 0 }, options)).rejects.toThrow('task limit');
    await Promise.all(accepted);
    expect(run.full).toBe(false);
  });
});

it('skips the wire codec entirely in disabled mode', async () => {
  const input = new Uint8Array([4]);
  const run = manager(false).register('cpu', {
    filename,
    name: 'transfer',
    inline: (value: Uint8Array) => value,
    encode: () => {
      throw new Error('must not encode');
    },
    decode: () => {
      throw new Error('must not decode');
    },
    dispatch: null,
    discard: () => {},
  });
  expect(await run.run(input, { signal: owner.signal })).toBe(input);
});

it('holds inline admission until an asynchronous handler settles', async () => {
  const pool = manager(false, 0);
  const completion = Promise.withResolvers<number>();
  const run = pool.register('cpu', {
    filename,
    name: 'identify',
    inline: () => completion.promise,
    encode: (value: number) => ({ value, transferList: [], release: null }),
    decode: (value: number) => value,
    dispatch: null,
    discard: () => {},
  });
  const pending = run.run(1, { signal: owner.signal });
  await Promise.resolve();
  await Promise.resolve();
  expect(run.full).toBe(true);
  await expect(run.run(2, { signal: owner.signal })).rejects.toThrow('task limit');
  completion.resolve(1);
  expect(await pending).toBe(1);
  expect(run.full).toBe(false);
});

it('waits before encoding and drains worker-only submissions beyond pool capacity', async () => {
  const pool = manager(true, 0);
  const encode = vi.fn((input: { delay: number }) => ({
    value: input,
    transferList: [],
    release: null,
  }));
  const run = pool.register('cpu', {
    filename,
    name: 'identify',
    inline: () => {
      throw new Error('Waiting tasks must stay in workers');
    },
    encode,
    decode: (value: Awaited<ReturnType<typeof identifyTask>>) => value,
    dispatch: null,
    discard: () => {},
  });
  const options = { signal: owner.signal, whenFull: 'wait' } as const;
  const running = [
    run.run({ delay: 20 }, options),
    run.run({ delay: 0 }, options),
    run.run({ delay: 0 }, options),
  ];
  await Promise.resolve();
  expect(encode).toHaveBeenCalledTimes(1);
  const closing = pool.close();
  expect((await Promise.all(running)).map((result) => result.isMainThread)).toEqual([
    false,
    false,
    false,
  ]);
  await closing;
  expect(encode).toHaveBeenCalledTimes(3);
});

it('cancels a capacity waiter before encoding and admits the next waiter', async () => {
  const pool = manager(true, 0);
  const encode = vi.fn((input: { delay: number }) => ({
    value: input,
    transferList: [],
    release: null,
  }));
  const run = pool.register('cpu', {
    filename,
    name: 'identify',
    inline: identifyTask,
    encode,
    decode: (value: Awaited<ReturnType<typeof identifyTask>>) => value,
    dispatch: null,
    discard: () => {},
  });
  const cancellation = new AbortController();
  const options = { signal: owner.signal, whenFull: 'wait' } as const;
  const first = run.run({ delay: 20 }, options);
  const cancelled = run.run({ delay: 1000 }, { signal: cancellation.signal, whenFull: 'wait' });
  const rejected = expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
  const last = run.run({ delay: 0 }, options);
  cancellation.abort();
  await rejected;
  expect((await Promise.all([first, last])).map((result) => result.isMainThread)).toEqual([
    false,
    false,
  ]);
  expect(encode.mock.calls.map(([input]) => input.delay)).toEqual([20, 0]);
});

it('transfers owned buffers in both directions', async () => {
  const input = new Uint8Array([4]);
  const run = manager(true).register('cpu', {
    filename,
    name: 'transfer',
    inline: (value: Uint8Array<ArrayBuffer>) => value,
    encode: (value: Uint8Array<ArrayBuffer>) => ({
      value,
      transferList: [value.buffer],
      release: null,
    }),
    decode: (value: Uint8Array<ArrayBuffer>) => value,
    dispatch: null,
    discard: () => {},
  });
  expect(Array.from(await run.run(input, { signal: owner.signal }))).toEqual([5]);
  expect(input.byteLength).toBe(0);
});

it('cancels active worker tasks and accepts replacements', async () => {
  const run = task(manager(true));
  const cancellation = new AbortController();
  const pending = run.run({ delay: 1000 }, { signal: cancellation.signal });
  const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  await setTimeout(50);
  cancellation.abort();
  await rejected;
  expect((await run.run({ delay: 0 }, { signal: owner.signal })).isMainThread).toBe(false);
});

it.each([false, true])(
  'removes its caller listener when a task settles (workers enabled: %s)',
  async (enabled) => {
    const run = task(manager(enabled));
    const caller = new AbortController();
    await run.run({ delay: 0 }, { signal: caller.signal });
    await expect(run.run({ delay: 0, fail: true }, { signal: caller.signal })).rejects.toThrow(
      'task failed',
    );
    expect(getEventListeners(caller.signal, 'abort')).toHaveLength(0);
  },
);

it('honors the global switch over per-kind enablement', async () => {
  const pool = new WorkerPoolManager(
    { enabled: false, kinds: { cpu: { enabled: true } } },
    { backend: nativeWorkerBackend, signal: owner.signal, resources: () => null },
  );
  managers.push(pool);
  expect(task(pool).mode).toBe('inline');
});

it('honors per-kind disablement and validates limits', () => {
  const pool = new WorkerPoolManager(
    { enabled: true, kinds: { cpu: { enabled: false }, invalid: { max_threads: 0 } } },
    { backend: nativeWorkerBackend, signal: owner.signal, resources: () => null },
  );
  managers.push(pool);
  expect(task(pool).mode).toBe('inline');
  expect(() =>
    pool.register('invalid', {
      filename,
      name: 'identify',
      inline: identifyTask,
      encode: (input: { delay: number }) => ({ value: input, transferList: [], release: null }),
      decode: (value: Awaited<ReturnType<typeof identifyTask>>) => value,
      dispatch: null,
      discard: () => {},
    }),
  ).toThrow(WorkerPoolError);
});

it('rejects a crashed task and starts a replacement', async () => {
  const pool = manager(true);
  const crash = pool.register('cpu', {
    filename,
    name: 'crash',
    inline: () => undefined,
    encode: () => ({ value: null, transferList: [], release: null }),
    decode: () => undefined,
    dispatch: null,
    discard: () => {},
  });
  await expect(crash.run(undefined, { signal: owner.signal })).rejects.toThrow();
  expect((await task(pool).run({ delay: 0 }, { signal: owner.signal })).isMainThread).toBe(false);
});

it('aborts active work when its owner closes', async () => {
  const lifetime = new AbortController();
  const pool = new WorkerPoolManager(
    { enabled: true, kinds: {} },
    { backend: nativeWorkerBackend, signal: lifetime.signal, resources: () => null },
  );
  managers.push(pool);
  const run = task(pool);
  const rejected = expect(run.run({ delay: 1000 }, { signal: owner.signal })).rejects.toMatchObject(
    { name: 'AbortError' },
  );
  const closing = pool.close();
  lifetime.abort();
  await rejected;
  await closing;
  expect(() => task(pool)).toThrow(WorkerPoolError);
});

it.each([false, true])(
  'aborts running, queued, and waiting tasks when its owner aborts (workers enabled: %s)',
  async (enabled) => {
    const lifetime = new AbortController();
    const pool = new WorkerPoolManager(
      { enabled, kinds: { cpu: { max_threads: 1, max_queue: 1 } } },
      { backend: nativeWorkerBackend, signal: lifetime.signal, resources: () => null },
    );
    managers.push(pool);
    const run = task(pool);
    const caller = new AbortController();
    const options = { signal: caller.signal, whenFull: 'wait' } as const;
    // One task runs, one is queued in the pool, and one waits for admission.
    const settled = Promise.allSettled(
      [1000, 1000, 1000].map((delay) => run.run({ delay }, options)),
    );
    await setTimeout(50);
    lifetime.abort();
    expect(
      (await settled).map((result) => result.status === 'rejected' && result.reason.name),
    ).toEqual(['AbortError', 'AbortError', 'AbortError']);
    expect(getEventListeners(caller.signal, 'abort')).toHaveLength(0);
  },
);

it('rejects duplicate registrations', () => {
  const pool = manager(false);
  task(pool);
  expect(() => task(pool)).toThrow('already registered');
});

it('isolates admission limits between kinds', async () => {
  const pool = manager(true, 0);
  const first = task(pool).run({ delay: 10 }, { signal: owner.signal });
  const other = pool.register('other', {
    filename,
    name: 'identify',
    inline: identifyTask,
    encode: (input: { delay: number }) => ({ value: input, transferList: [], release: null }),
    decode: (value: Awaited<ReturnType<typeof identifyTask>>) => value,
    dispatch: null,
    discard: () => {},
  });
  expect((await other.run({ delay: 0 }, { signal: owner.signal })).isMainThread).toBe(false);
  await first;
});

/** A backend whose tasks wait until `fail` reports a pool failure, which also rejects them. */
function failingBackend(options: { failOnCreate: boolean }) {
  const waiting: ((error: Error) => void)[] = [];
  let fail: (error: Error) => void = () => {};
  const backend: WorkerPoolBackend<{
    min_threads: number;
    max_threads: number;
    max_queue: number;
    idle_timeout_ms: number;
  }> = (events) => {
    fail = events.onError;
    if (options.failOnCreate) {
      events.onError(new Error('no workers'));
    }
    const pool: WorkerPool = {
      register() {},
      run: () =>
        new Promise((_resolve, reject) => {
          waiting.push(reject);
        }),
      destroy: async () => {
        for (const reject of waiting.splice(0)) {
          reject(new Error('pool destroyed'));
        }
      },
      state: () => ({ idle: 0, threads: 1, queued: waiting.length }),
    };
    return pool;
  };
  return { backend, fail: (error: Error) => fail(error) };
}

function callingThreadTask(pool: WorkerPoolManager) {
  return pool.register('cpu', {
    filename,
    name: 'identify',
    inline: (input: { value: number }) => ({ ...input, thread: 'calling' }),
    encode: (input: { value: number }) => ({ value: input, transferList: [], release: null }),
    decode: (output: { value: number; thread: string }) => output,
    dispatch: null,
    discard: () => {},
  });
}

it('runs accepted and later tasks on the calling thread once the pool fails', async () => {
  const { backend, fail } = failingBackend({ failOnCreate: false });
  const pool = new WorkerPoolManager(
    { enabled: true, kinds: {} },
    { backend, signal: owner.signal, resources: () => null },
  );
  managers.push(pool);
  const task = callingThreadTask(pool);
  const modeBefore = task.mode;
  const accepted = task.run({ value: 1 }, { signal: owner.signal });
  await setTimeout(0);
  fail(new Error('worker failed to load'));
  expect({
    modeBefore,
    accepted: await accepted,
    later: await task.run({ value: 2 }, { signal: owner.signal }),
    modeAfter: task.mode,
  }).toEqual({
    modeBefore: 'worker',
    accepted: { value: 1, thread: 'calling' },
    later: { value: 2, thread: 'calling' },
    modeAfter: 'inline',
  });
});

it('runs a kind on the calling thread when its pool fails while starting', async () => {
  const { backend } = failingBackend({ failOnCreate: true });
  const pool = new WorkerPoolManager(
    { enabled: true, kinds: {} },
    { backend, signal: owner.signal, resources: () => null },
  );
  managers.push(pool);
  const task = callingThreadTask(pool);
  expect({
    mode: task.mode,
    result: await task.run({ value: 3 }, { signal: owner.signal }),
  }).toEqual({ mode: 'inline', result: { value: 3, thread: 'calling' } });
});

it.each([false, true])(
  'rejects worker-only tasks after a pool failure (during startup: %s)',
  async (failOnCreate) => {
    const { backend, fail } = failingBackend({ failOnCreate });
    const pool = new WorkerPoolManager(
      { enabled: true, kinds: { cpu: { max_threads: 1, max_queue: 0 } } },
      { backend, signal: owner.signal, resources: () => null },
    );
    managers.push(pool);
    const inline = vi.fn(() => 0);
    const task = pool.register('cpu', {
      filename,
      name: 'identify',
      failureMode: 'reject',
      inline,
      encode: (input: number) => ({ value: input, transferList: [], release: null }),
      decode: (output: number) => output,
      dispatch: null,
      discard: () => {},
    });
    const options = { signal: owner.signal, whenFull: 'wait' } as const;
    const pending = task.run(1, options);
    const rejected = expect(pending).rejects.toThrow();
    const waiting = task.run(2, options);
    const waitingRejected = expect(waiting).rejects.toThrow();
    if (!failOnCreate) {
      await setTimeout(0);
      fail(new Error('worker failed to load'));
    }
    await Promise.all([rejected, waitingRejected]);
    await expect(task.run(3, options)).rejects.toThrow('failed');
    expect(inline).not.toHaveBeenCalled();
  },
);

it('releases each encoded input once after its worker task settles', async () => {
  const lifetime = new AbortController();
  const pool = new WorkerPoolManager(
    { enabled: true, kinds: { cpu: { max_threads: 1, max_queue: 4 } } },
    { backend: nativeWorkerBackend, signal: lifetime.signal, resources: () => null },
  );
  managers.push(pool);
  const released: string[] = [];
  const encodeAbort = new AbortController();
  const run = pool.register('cpu', {
    filename,
    name: 'identify',
    inline: (input: { delay: number; fail?: boolean; label: string }) => identifyTask(input),
    encode: (input: { delay: number; fail?: boolean; label: string }) => {
      if (input.label === 'aborted while encoding') {
        encodeAbort.abort();
      }
      return { value: input, transferList: [], release: () => released.push(input.label) };
    },
    decode: (output: Awaited<ReturnType<typeof identifyTask>>) => output,
    dispatch: null,
    discard: () => {},
  });
  await run.run({ delay: 0, label: 'result' }, { signal: owner.signal });
  await expect(
    run.run({ delay: 0, fail: true, label: 'handler error' }, { signal: owner.signal }),
  ).rejects.toThrow('task failed');
  await expect(
    run.run({ delay: 0, label: 'aborted while encoding' }, { signal: encodeAbort.signal }),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(released).toEqual(['result', 'handler error', 'aborted while encoding']);
  const settled = Promise.allSettled([
    run.run({ delay: 1000, label: 'running at shutdown' }, { signal: owner.signal }),
    run.run({ delay: 0, label: 'in a ring at shutdown' }, { signal: owner.signal }),
  ]);
  await setTimeout(50);
  lifetime.abort();
  await settled;
  await pool.close();
  expect(released.slice(3).sort()).toEqual(['in a ring at shutdown', 'running at shutdown']);
});

it('drops a decoded result when the caller cancels before the task settles', async () => {
  const pool = manager(true);
  const discarded: unknown[] = [];
  const decoded: unknown[] = [];
  const cancel = new AbortController();
  const run = pool.register('cpu', {
    filename,
    name: 'identify',
    inline: identifyTask,
    encode: (input: { delay: number }) => ({
      value: input,
      transferList: [],
      // The backend decodes the result, resolves the task, and releases it.
      release: () => cancel.abort(),
    }),
    decode: (output: Awaited<ReturnType<typeof identifyTask>>) => {
      decoded.push(output);
      return output;
    },
    dispatch: null,
    discard: (output) => discarded.push(output.isMainThread),
  });
  await expect(run.run({ delay: 0 }, { signal: cancel.signal })).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect({ discarded, decoded: decoded.length }).toEqual({ discarded: [], decoded: 1 });
});
