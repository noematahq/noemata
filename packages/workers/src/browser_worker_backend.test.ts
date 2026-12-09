import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkerPoolManager } from './worker_pool_manager.ts';
import { browserWorkerBackend, CANCELLED_TASK_LIMIT_MS } from './browser_worker_backend.ts';
import type { WorkerBackendBrowserOptions, WorkerResourceProvider } from './worker_pool_backend.ts';
import type { WorkerChannel } from './worker_channel.ts';
import type { WorkerKindConfig } from './worker_pool_types.ts';
import { FakeWorker } from './testing/fake_browser_worker.ts';

const owners: AbortController[] = [];
const managers: WorkerPoolManager<WorkerBackendBrowserOptions>[] = [];
const filename = new URL('https://example.test/assets/sql-hash.js');
/** How often each encoded input was released, in encoding order. */
const releases: number[] = [];
/** The byte lengths of results the pool discarded. */
const discarded: number[] = [];

beforeEach(() => {
  vi.stubGlobal('Worker', FakeWorker);
  FakeWorker.instances = [];
});
afterEach(async () => {
  owners.splice(0).forEach((owner) => owner.abort());
  await Promise.all(managers.splice(0).map((manager) => manager.destroy()));
  // Every encoded input is released exactly once, whatever path settled its task.
  discarded.length = 0;
  const released = releases.splice(0);
  expect(released).toEqual(released.map(() => 1));
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function setup(
  config: WorkerKindConfig<WorkerBackendBrowserOptions> = {},
  resources: WorkerResourceProvider | null = null,
  dispatch: ((input: ArrayBuffer, worker: WorkerChannel) => void) | null = null,
) {
  const owner = new AbortController();
  owners.push(owner);
  const manager = new WorkerPoolManager(
    { enabled: true, kinds: { sql: { max_threads: 1, ...config } } },
    {
      signal: owner.signal,
      backend: browserWorkerBackend,
      resources: () => resources,
    },
  );
  managers.push(manager);
  const task = manager.register('sql', {
    filename,
    name: 'echo',
    inline: (value: ArrayBuffer) => value,
    encode: (value: ArrayBuffer) => {
      const index = releases.push(0) - 1;
      return { value, transferList: [value], release: () => releases[index]!++ };
    },
    decode: (value: ArrayBuffer) => value,
    discard: (value: ArrayBuffer) => discarded.push(value.byteLength),
    dispatch,
  });
  return { manager, task, owner, options: { signal: owner.signal } };
}

async function submitted() {
  await Promise.resolve();
  await Promise.resolve();
}

it('waits for readiness, transfers ownership and drains queued work', async () => {
  const { task, manager, options } = setup({ max_queue: 1 });
  const input = new Uint8Array([7]).buffer;
  const first = task.run(input, options);
  const second = task.run(new Uint8Array([8]).buffer, options);
  await expect(task.run(new ArrayBuffer(0), options)).rejects.toThrow('task limit');
  await submitted();
  const worker = FakeWorker.instances[0]!;
  expect(worker.requests).toEqual([]);
  worker.ready();
  expect(input.byteLength).toBe(0);
  const closed = manager.close();
  worker.finish();
  expect(new Uint8Array(await first)).toEqual(new Uint8Array([7]));
  worker.finish();
  expect(new Uint8Array(await second)).toEqual(new Uint8Array([8]));
  await closed;
  expect({ terminated: worker.terminated, inits: worker.inits }).toEqual({
    terminated: true,
    inits: [],
  });
});

it('cancels queued work without detaching its input or terminating active work', async () => {
  const { task, options } = setup();
  const first = task.run(new ArrayBuffer(1), options);
  const cancellation = new AbortController();
  const input = new ArrayBuffer(2);
  const queued = task.run(input, { signal: cancellation.signal });
  const rejected = expect(queued).rejects.toMatchObject({ name: 'AbortError' });
  await submitted();
  cancellation.abort();
  await rejected;
  const worker = FakeWorker.instances[0]!;
  expect({ bytes: input.byteLength, terminated: worker.terminated }).toEqual({
    bytes: 2,
    terminated: false,
  });
  worker.ready();
  worker.finish();
  await first;
});

it('lets a worker end a cancelled task and then gives it the next one', async () => {
  const { task, options } = setup();
  const cancellation = new AbortController();
  const first = task.run(new ArrayBuffer(0), { signal: cancellation.signal });
  const rejected = expect(first).rejects.toMatchObject({ name: 'AbortError' });
  await submitted();
  const worker = FakeWorker.instances[0]!;
  worker.ready();
  cancellation.abort();
  await rejected;
  const second = task.run(new ArrayBuffer(1), options);
  await submitted();
  expect({ requests: worker.requests.length, releases }).toEqual({ requests: 1, releases: [0, 0] });
  // Ends the cancelled task; its result is discarded and the worker takes the queued one.
  worker.finish();
  expect({ requests: worker.requests.length, releases, discarded }).toEqual({
    requests: 2,
    releases: [1, 0],
    discarded: [0],
  });
  worker.finish();
  expect((await second).byteLength).toBe(1);
  expect(discarded).toEqual([0]);
  expect({ workers: FakeWorker.instances.length, terminated: worker.terminated }).toEqual({
    workers: 1,
    terminated: false,
  });
});

it('replaces a worker whose cancelled task runs past the limit', async () => {
  vi.useFakeTimers();
  const { task, options } = setup();
  const cancellation = new AbortController();
  const first = task.run(new ArrayBuffer(0), { signal: cancellation.signal });
  const rejected = expect(first).rejects.toMatchObject({ name: 'AbortError' });
  await submitted();
  FakeWorker.instances[0]!.ready();
  cancellation.abort();
  await rejected;
  const second = task.run(new ArrayBuffer(1), options);
  await vi.advanceTimersByTimeAsync(CANCELLED_TASK_LIMIT_MS - 1);
  expect(releases).toEqual([0, 0]);
  await vi.advanceTimersByTimeAsync(1);
  expect({ terminated: FakeWorker.instances[0]!.terminated, releases }).toEqual({
    terminated: true,
    releases: [1, 0],
  });
  FakeWorker.instances[1]!.ready();
  FakeWorker.instances[1]!.finish();
  expect((await second).byteLength).toBe(1);
});

it('gives a queued task to a free worker instead of one that is still loading', async () => {
  const { task, options } = setup({ min_threads: 1, max_threads: 2 });
  const first = task.run(new ArrayBuffer(1), options);
  await submitted();
  const warm = FakeWorker.instances[0]!;
  warm.ready();
  const second = task.run(new ArrayBuffer(2), options);
  await submitted();
  const loading = FakeWorker.instances[1]!;
  warm.finish();
  expect((await first).byteLength).toBe(1);
  warm.finish();
  expect((await second).byteLength).toBe(2);
  loading.ready();
  expect(loading.requests).toEqual([]);
});

it('keeps task failures recoverable and rejects clone failures without poisoning the worker', async () => {
  const { task, options } = setup();
  const first = task.run(new ArrayBuffer(0), options);
  const rejected = expect(first).rejects.toThrow('handler failed');
  await submitted();
  const worker = FakeWorker.instances[0]!;
  worker.ready();
  worker.respond({ id: worker.requests[0]!.id, error: new Error('handler failed') });
  await rejected;
  const original = worker.postMessage;
  worker.postMessage = () => {
    throw new DOMException('cannot clone', 'DataCloneError');
  };
  await expect(task.run(new ArrayBuffer(0), options)).rejects.toMatchObject({
    name: 'DataCloneError',
  });
  worker.postMessage = original;
  const next = task.run(new ArrayBuffer(0), options);
  await submitted();
  worker.finish();
  await next;
  expect(FakeWorker.instances).toHaveLength(1);
});

it('retires idle workers while retaining the configured minimum', async () => {
  vi.useFakeTimers();
  const { task, options } = setup({ min_threads: 1, max_threads: 2, idle_timeout_ms: 10 });
  const results = [task.run(new ArrayBuffer(0), options), task.run(new ArrayBuffer(0), options)];
  await submitted();
  FakeWorker.instances.forEach((worker) => worker.ready());
  FakeWorker.instances.forEach((worker) => worker.finish());
  await Promise.all(results);
  await vi.advanceTimersByTimeAsync(11);
  expect(FakeWorker.instances.filter((worker) => !worker.terminated)).toHaveLength(1);
});

describe.each(['load', 'timeout', 'decode'] as const)('fatal startup failure: %s', (failure) => {
  it('runs accepted and later tasks on the calling thread without respawning', async () => {
    vi.useFakeTimers();
    const { task, options } = setup();
    const first = task.run(new ArrayBuffer(1), options);
    const second = task.run(new ArrayBuffer(2), options);
    await submitted();
    const worker = FakeWorker.instances[0]!;
    if (failure === 'load') {
      worker.onerror?.({ message: '404', preventDefault() {} });
    } else if (failure === 'decode') {
      worker.onmessageerror?.();
    } else {
      await vi.advanceTimersByTimeAsync(30_001);
    }
    const later = await task.run(new ArrayBuffer(3), options);
    expect({
      lengths: [(await first).byteLength, (await second).byteLength, later.byteLength],
      mode: task.mode,
      workers: FakeWorker.instances.length,
      terminated: worker.terminated,
    }).toEqual({ lengths: [1, 2, 3], mode: 'inline', workers: 1, terminated: true });
  });
});

it.each(['{"max_old_generation_size_mb":64}', '{"max_young_generation_size_mb":16}'])(
  'rejects browser heap limits explicitly (%s)',
  (json) => {
    const invalidConfig: WorkerKindConfig<WorkerBackendBrowserOptions> = JSON.parse(json);
    expect(() => setup(invalidConfig)).toThrow('heap limits');
  },
);

it('cancels every accepted task when the owner closes', async () => {
  const { task, options, owner, manager } = setup({ min_threads: 1 });
  const results = [task.run(new ArrayBuffer(0), options), task.run(new ArrayBuffer(0), options)];
  const rejected = results.map((result) =>
    expect(result).rejects.toMatchObject({ name: 'AbortError' }),
  );
  await submitted();
  FakeWorker.instances[0]!.ready();
  owner.abort();
  await Promise.all(rejected);
  await manager.close();
  expect(FakeWorker.instances.every((worker) => worker.terminated)).toBe(true);
  expect(FakeWorker.instances).toHaveLength(1);
});

it('replaces crashed workers without retrying the failed task', async () => {
  const { task, options } = setup();
  const first = task.run(new ArrayBuffer(0), options);
  const rejected = expect(first).rejects.toThrow('crashed');
  const second = task.run(new ArrayBuffer(0), options);
  await submitted();
  FakeWorker.instances[0]!.ready();
  FakeWorker.instances[0]!.onerror?.({ message: 'crashed', preventDefault() {} });
  await rejected;
  FakeWorker.instances[1]!.ready();
  FakeWorker.instances[1]!.finish();
  await second;
  expect(FakeWorker.instances.map((worker) => worker.requests.length)).toEqual([1, 1]);
});

it('creates no Web Workers when the kind is disabled', async () => {
  const { task, options } = setup({ enabled: false });
  const value = new ArrayBuffer(2);
  expect(await task.run(value, options)).toBe(value);
  expect(FakeWorker.instances).toEqual([]);
});

describe('worker resources', () => {
  /** Numbered resources; `disposed[i]` counts the disposals of worker `i`'s resources. */
  function resourceSetup(
    config: WorkerKindConfig<WorkerBackendBrowserOptions> = {},
    data: (id: number) => unknown = (id) => ({ id }),
  ) {
    const disposed: number[] = [];
    const result = setup(config, () => {
      const id = disposed.push(0) - 1;
      return { data: data(id), dispose: () => disposed[id]!++ };
    });
    return { ...result, disposed };
  }

  it('posts the data before the first task and disposes it on close', async () => {
    const { task, manager, options, disposed } = resourceSetup();
    const first = task.run(new ArrayBuffer(1), options);
    await submitted();
    const worker = FakeWorker.instances[0]!;
    expect({ inits: worker.inits, requests: worker.requests.length }).toEqual({
      inits: [{ resources: { id: 0 } }],
      requests: 0,
    });
    worker.ready();
    worker.finish();
    await first;
    expect(disposed).toEqual([0]);
    await manager.close();
    expect({ terminated: worker.terminated, disposed }).toEqual({
      terminated: true,
      disposed: [1],
    });
  });

  it('disposes a retired idle worker', async () => {
    vi.useFakeTimers();
    const { task, options, disposed } = resourceSetup({ idle_timeout_ms: 10 });
    const first = task.run(new ArrayBuffer(0), options);
    await submitted();
    FakeWorker.instances[0]!.ready();
    FakeWorker.instances[0]!.finish();
    await first;
    await vi.advanceTimersByTimeAsync(11);
    expect({ terminated: FakeWorker.instances[0]!.terminated, disposed }).toEqual({
      terminated: true,
      disposed: [1],
    });
  });

  it('disposes a worker terminated after a cancelled task before its replacement starts', async () => {
    vi.useFakeTimers();
    const { task, options, disposed } = resourceSetup();
    const cancellation = new AbortController();
    const first = task.run(new ArrayBuffer(0), { signal: cancellation.signal });
    const rejected = expect(first).rejects.toMatchObject({ name: 'AbortError' });
    await submitted();
    FakeWorker.instances[0]!.ready();
    cancellation.abort();
    await rejected;
    const second = task.run(new ArrayBuffer(1), options);
    expect(disposed).toEqual([0]);
    await vi.advanceTimersByTimeAsync(CANCELLED_TASK_LIMIT_MS);
    expect({ disposed, inits: FakeWorker.instances.map((worker) => worker.inits) }).toEqual({
      disposed: [1, 0],
      inits: [[{ resources: { id: 0 } }], [{ resources: { id: 1 } }]],
    });
    FakeWorker.instances[1]!.ready();
    FakeWorker.instances[1]!.finish();
    expect((await second).byteLength).toBe(1);
  });

  it('disposes a worker that fails during a task or during startup', async () => {
    const { task, options, disposed } = resourceSetup();
    const first = task.run(new ArrayBuffer(0), options);
    const rejected = expect(first).rejects.toThrow('crashed');
    await submitted();
    FakeWorker.instances[0]!.ready();
    FakeWorker.instances[0]!.onerror?.({ message: 'crashed', preventDefault() {} });
    await rejected;
    const second = task.run(new ArrayBuffer(0), options);
    await submitted();
    expect(disposed).toEqual([1, 0]);
    // A startup failure fails the pool; the accepted task falls back inline.
    FakeWorker.instances[1]!.onerror?.({ message: '404', preventDefault() {} });
    await second;
    expect({ disposed, mode: task.mode }).toEqual({ disposed: [1, 1], mode: 'inline' });
  });

  it('decodes a result before replacing its worker with one for another module', async () => {
    const { manager, options, disposed } = resourceSetup();
    /** The disposal counts that each decoded result observed. */
    const observed: number[][] = [];
    const register = (url: URL) =>
      manager.register('sql', {
        filename: url,
        name: 'observe',
        inline: (value: ArrayBuffer) => value,
        encode: (value: ArrayBuffer) => ({ value, transferList: [], release: null }),
        decode: (value: ArrayBuffer) => {
          observed.push([...disposed]);
          return value;
        },
        dispatch: null,
        discard: () => {},
      });
    const first = register(filename).run(new ArrayBuffer(1), options);
    await submitted();
    FakeWorker.instances[0]!.ready();
    const second = register(new URL('https://example.test/assets/other.js')).run(
      new ArrayBuffer(2),
      options,
    );
    await submitted();
    // The result frees the only thread, so the pool terminates its worker for the queued module.
    FakeWorker.instances[0]!.finish();
    expect((await first).byteLength).toBe(1);
    FakeWorker.instances[1]!.ready();
    FakeWorker.instances[1]!.finish();
    expect((await second).byteLength).toBe(2);
    expect({ observed, disposed }).toEqual({ observed: [[0], [1, 0]], disposed: [1, 0] });
  });

  it('disposes the data at once when the init message cannot be posted', async () => {
    const { task, options, disposed } = resourceSetup({}, () => () => undefined);
    const value = await task.run(new ArrayBuffer(2), options);
    expect({
      inline: value.byteLength,
      disposed,
      terminated: FakeWorker.instances.map((worker) => worker.terminated),
      mode: task.mode,
    }).toEqual({ inline: 2, disposed: [1], terminated: [true], mode: 'inline' });
  });
});

describe('worker channels', () => {
  /** Records the channel of each dispatch and posts a `sync` control on it. */
  function dispatches() {
    const channels: WorkerChannel[] = [];
    return {
      channels,
      dispatch: (_input: ArrayBuffer, worker: WorkerChannel) => {
        channels.push(worker);
        worker.post('sync', channels.length, []);
      },
    };
  }

  it('posts the controls of a dispatch ahead of its task and later controls to an idle worker', async () => {
    const { channels, dispatch } = dispatches();
    const { task, options } = setup({}, null, dispatch);
    const first = task.run(new ArrayBuffer(1), options);
    await submitted();
    const worker = FakeWorker.instances[0]!;
    expect(worker.posted).toEqual([]);
    worker.ready();
    worker.finish();
    await first;
    channels[0]!.post('dispose', null, []);
    const second = task.run(new ArrayBuffer(2), options);
    await submitted();
    worker.finish();
    await second;
    expect({ posted: worker.posted, same: channels[0] === channels[1] }).toEqual({
      posted: ['sync', 1, 'dispose', 'sync', 2],
      same: true,
    });
  });

  it('neither sets nor clears the idle timer of a worker it posts to', async () => {
    vi.useFakeTimers();
    const { channels, dispatch } = dispatches();
    const { task, options } = setup({ idle_timeout_ms: 10 }, null, dispatch);
    const first = task.run(new ArrayBuffer(1), options);
    await submitted();
    const worker = FakeWorker.instances[0]!;
    worker.ready();
    worker.finish();
    await first;
    await vi.advanceTimersByTimeAsync(6);
    channels[0]!.post('dispose', null, []);
    await vi.advanceTimersByTimeAsync(5);
    expect({ terminated: worker.terminated, aborted: channels[0]!.signal.aborted }).toEqual({
      terminated: true,
      aborted: true,
    });
  });

  it('rejects only the task whose dispatch throws', async () => {
    const failure = new Error('dispatch failed');
    const { task, options } = setup({}, null, (input) => {
      if (input.byteLength === 0) {
        throw failure;
      }
    });
    const rejected = task.run(new ArrayBuffer(0), options);
    await submitted();
    const worker = FakeWorker.instances[0]!;
    worker.ready();
    await expect(rejected).rejects.toBe(failure);
    const next = task.run(new ArrayBuffer(3), options);
    await submitted();
    worker.finish();
    expect({
      bytes: (await next).byteLength,
      workers: FakeWorker.instances.length,
      terminated: worker.terminated,
    }).toEqual({ bytes: 3, workers: 1, terminated: false });
  });

  it('rejects each task whose own dispatch posted a control that throws, and runs an unrelated task on the next worker', async () => {
    const { manager, options } = setup({ max_queue: 4 });
    const failure = new Error('control failed');
    const register = (
      name: string,
      dispatch: ((input: ArrayBuffer, worker: WorkerChannel) => void) | null,
    ) =>
      manager.register('sql', {
        filename,
        name,
        inline: (value: ArrayBuffer) => value,
        encode: (value: ArrayBuffer) => ({ value, transferList: [], release: null }),
        decode: (value: ArrayBuffer) => value,
        discard: () => {},
        dispatch,
      });
    const failing = register('failing', (_input, worker) => worker.post('fail', null, []));
    const unrelated = register('unrelated', null);
    const outcomes = [1, 2, 3].map((bytes) =>
      failing.run(new ArrayBuffer(bytes), options).then(
        () => 'resolved',
        (error: unknown) => error,
      ),
    );
    const other = unrelated.run(new ArrayBuffer(4), options);
    for (let index = 0; index < 3; index++) {
      await submitted();
      const worker = FakeWorker.instances.at(-1)!;
      worker.ready();
      worker.respond({ controlError: failure, control: worker.controls.at(-1)! });
    }
    await submitted();
    const last = FakeWorker.instances.at(-1)!;
    last.ready();
    last.finish();
    expect({
      outcomes: await Promise.all(outcomes),
      other: (await other).byteLength,
      workers: FakeWorker.instances.length,
      terminated: FakeWorker.instances.map((worker) => worker.terminated),
      mode: failing.mode,
    }).toEqual({
      outcomes: [failure, failure, failure],
      other: 4,
      workers: 4,
      terminated: [true, true, true, false],
      mode: 'worker',
    });
  });

  it('returns a task posted behind a control of another dispatch that throws to the queue', async () => {
    const channels: WorkerChannel[] = [];
    const { manager, options } = setup();
    const task = manager.register('sql', {
      filename,
      name: 'copy',
      inline: (value: ArrayBuffer) => value,
      encode: (value: ArrayBuffer) => ({ value, transferList: [], release: null }),
      decode: (value: ArrayBuffer) => value,
      discard: () => {},
      dispatch: (_input, worker) => channels.push(worker),
    });
    const first = task.run(new ArrayBuffer(1), options);
    await submitted();
    const failing = FakeWorker.instances[0]!;
    failing.ready();
    failing.finish();
    await first;
    const failure = new Error('control failed');
    channels[0]!.post('dispose', null, []);
    const second = task.run(new ArrayBuffer(2), options);
    await submitted();
    failing.respond({ controlError: failure, control: 0 });
    const replacement = FakeWorker.instances[1]!;
    replacement.ready();
    replacement.finish();
    expect({
      bytes: (await second).byteLength,
      posted: FakeWorker.instances.map((worker) => worker.posted),
      reasons: channels.map((channel) => channel.signal.aborted && channel.signal.reason),
    }).toEqual({
      bytes: 2,
      posted: [[1, 'dispose', 2], [2]],
      reasons: [failure, failure, false],
    });
  });

  it('aborts the signal of a failed worker and of every worker at close', async () => {
    const { channels, dispatch } = dispatches();
    const { task, manager, options } = setup({ max_threads: 2 }, null, dispatch);
    const runs = [task.run(new ArrayBuffer(1), options), task.run(new ArrayBuffer(2), options)];
    const crashed = expect(runs[0]).rejects.toThrow('crashed');
    await submitted();
    FakeWorker.instances.forEach((worker) => worker.ready());
    FakeWorker.instances[0]!.onerror?.({ message: 'crashed', preventDefault() {} });
    await crashed;
    const afterCrash = channels.map((channel) => channel.signal.aborted);
    FakeWorker.instances[1]!.finish();
    await runs[1];
    await manager.destroy();
    channels[1]!.post('ignored', null, []);
    expect({
      afterCrash,
      afterClose: channels.map((channel) => channel.signal.aborted),
      posted: FakeWorker.instances[1]!.posted,
    }).toEqual({
      afterCrash: [true, false],
      afterClose: [true, true],
      posted: ['sync', 2],
    });
  });
});
