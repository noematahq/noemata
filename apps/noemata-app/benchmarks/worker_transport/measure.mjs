/* eslint-disable no-console -- Benchmark output is the machine-readable result. */
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { nativeWorkerBackend } from '@noemata/workers/native_worker_backend.ts';
import { SharedRecordRing } from '@noemata/workers/shared_record_ring.ts';
import { WorkerPoolManager } from '@noemata/workers/worker_pool_manager.ts';
import { ringBytes } from './ring_bytes.mjs';
import {
  COMPLETION_BYTES,
  CPU_REQUEST,
  REQUEST_BYTES,
  readCompletion,
  writeRequest,
} from './record_codec.mjs';

/**
 * Runs one measurement in a fresh process and prints per-task CPU and latency
 * figures as one JSON line. Run with `node measure.mjs <variant> <in flight> <tasks>`.
 */
const [variant = 'ring', inflightText = '1', countText = '50000'] = process.argv.slice(2);
const inflight = Number(inflightText);
const count = Number(countText);
assert(Number.isSafeInteger(inflight) && inflight > 0 && Number.isSafeInteger(count));

const workerURL = new URL('./transport_worker.mjs', import.meta.url);
const parameters = ['checkout', 300, 1_731_500_000_000];

/** The SQL worker message shape the native backend carries: plan handle, parameters, one Arrow packet. */
function sqlShapedValue() {
  return {
    plan: { id: 7, buffer: new SharedArrayBuffer(2048) },
    parameters,
    tables: [
      [
        'input',
        {
          buffers: {
            arrow: {
              schema: { id: 3, buffer: new SharedArrayBuffer(512) },
              schema_metadata: null,
              metadata: new SharedArrayBuffer(256),
              buffers: [new SharedArrayBuffer(4096), new SharedArrayBuffer(1024)],
              num_rows: 16,
            },
          },
          meta: { source: { kind: 'query', id: 'q1' } },
          column_meta: { duration: { unit: 'ms' } },
        },
      ],
    ],
  };
}

/** A pending task with a promise and an abort listener. */
class Pending {
  /** @param {AbortSignal} signal */
  constructor(signal) {
    this.signal = signal;
    const idle = () => {};
    this.abort = idle;
    /** @type {(value: unknown) => void} */
    this.resolve = idle;
    /** @type {(error: unknown) => void} */
    this.reject = idle;
    this.promise = new Promise((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
    });
    signal.addEventListener('abort', this.abort, { once: true });
  }

  /** @param {unknown} value */
  settle(value) {
    this.signal.removeEventListener('abort', this.abort);
    this.resolve(value);
  }
}

/** `postMessage` round trips with the native backend's request and response shape. */
async function postClient() {
  const worker = new Worker(workerURL, { workerData: { post: true } });
  /** @type {Map<number, Pending>} */
  const pending = new Map();
  let nextID = 0;
  await new Promise((resolve) => worker.once('message', resolve));
  worker.on('message', (message) => {
    const task = pending.get(message.id);
    pending.delete(message.id);
    task?.settle({ value: message.result, timing: message.timing });
  });
  const value = sqlShapedValue();
  /** @param {string} name @param {AbortSignal} signal */
  const submit = (name, signal) => {
    const task = new Pending(signal);
    const id = ++nextID;
    pending.set(id, task);
    worker.postMessage({ id, name, value });
    return task.promise;
  };
  return {
    run: (/** @type {AbortSignal} */ signal) => submit('noop', signal),
    workerCPU: async (/** @type {AbortSignal} */ signal) =>
      /** @type {{ value: NodeJS.CpuUsage }} */ (await submit('cpu', signal)).value,
    close: () => worker.terminate(),
  };
}

async function nativeClient() {
  const pool = nativeWorkerBackend({
    kind: 'bench',
    resources: null,
    min_threads: 1,
    max_threads: 1,
    max_queue: 1024,
    idle_timeout_ms: 60_000,
    onState: () => {},
    onError: (error) => {
      throw error;
    },
    onThreadStats: () => {},
    onThreadExit: () => {},
  });
  pool.register(workerURL);
  const value = sqlShapedValue();
  /** @param {string} name @param {AbortSignal} signal */
  const submit = (name, signal) =>
    pool.run(value, {
      filename: workerURL.href,
      name,
      transferList: [],
      signal,
      release: null,
      decode: (output) => output,
      discard: () => {},
      dispatch: null,
    });
  return {
    run: submit.bind(null, 'noop'),
    workerCPU: async (/** @type {AbortSignal} */ signal) =>
      /** @type {NodeJS.CpuUsage} */ ((await submit('cpu', signal)).value),
    close: () => pool.destroy(),
  };
}

/** `nativeWorkerBackend` tasks submitted through a `WorkerPoolManager` task definition. */
async function managerClient() {
  const owner = new AbortController();
  const manager = new WorkerPoolManager(
    {
      enabled: true,
      kinds: {
        bench: { min_threads: 1, max_threads: 1, max_queue: 1024, idle_timeout_ms: 60_000 },
      },
    },
    { backend: nativeWorkerBackend, signal: owner.signal, resources: () => null },
  );
  const value = sqlShapedValue();
  /** @param {string} name */
  const register = (name) =>
    manager.register('bench', {
      filename: workerURL,
      name,
      failureMode: 'reject',
      inline: () => {
        throw new Error('The benchmark runs every task in a worker');
      },
      encode: () => ({ value, transferList: [], release: null }),
      decode: (/** @type {unknown} */ output) => output,
      discard: () => {},
      dispatch: null,
    });
  const noop = register('noop');
  const cpu = register('cpu');
  return {
    run: (/** @type {AbortSignal} */ signal) => noop.run(null, { signal }),
    workerCPU: async (/** @type {AbortSignal} */ signal) =>
      /** @type {NodeJS.CpuUsage} */ (await cpu.run(null, { signal })),
    close: () => {
      owner.abort();
      return manager.destroy();
    },
  };
}

/**
 * Ring submission: one request record per task, completions drained after one
 * `Atomics.waitAsync` wake. `batch` publishes every request written in the same
 * microtask turn with one tail update.
 * @param {{ spin: number, batch: boolean }} options
 */
async function ringClient({ spin, batch }) {
  const capacity = 1024;
  const requests = SharedRecordRing.create(capacity, REQUEST_BYTES);
  const requestBytes = ringBytes(requests);
  const completions = SharedRecordRing.create(capacity, COMPLETION_BYTES);
  const worker = new Worker(workerURL, {
    workerData: {
      ring: { requests: requests.buffer, completions: completions.buffer, spin },
    },
  });
  worker.unref();
  /** @type {(Pending | undefined)[]} */
  const pending = new Array(capacity);
  let outstanding = 0;
  let nextID = 0;
  let armed = false;
  let unpublished = 0;
  const tables = [{ id: 1, refs: [0, 0, 256, 0, 256, 4096, 0, 4352, 1024] }];

  const flush = () => {
    requests.publish(unpublished);
    unpublished = 0;
  };
  const onWake = () => {
    armed = false;
    completions.unpark();
    for (let at = completions.peek(); at >= 0; at = completions.peek()) {
      const completion = readCompletion(completions.view, at);
      completions.consume();
      const slot = completion.id === CPU_REQUEST ? 0 : completion.id & (capacity - 1);
      const task = pending[slot];
      pending[slot] = undefined;
      if (--outstanding === 0) {
        // A pending `Atomics.waitAsync` does not keep the event loop alive; the worker handle does.
        worker.unref();
      }
      task?.settle(
        completion.id === CPU_REQUEST
          ? { value: { user: completion.timing.startedAt, system: completion.timing.runMs } }
          : { value: completion.refs, timing: completion.timing },
      );
    }
    arm();
  };
  const arm = () => {
    if (armed || outstanding === 0) {
      return;
    }
    armed = true;
    const wait = completions.waitAsync();
    if (wait === null) {
      queueMicrotask(onWake);
    } else {
      void wait.then(onWake);
    }
  };
  /** @param {number} id @param {AbortSignal} signal */
  const submit = (id, signal) => {
    const task = new Pending(signal);
    const at = requests.reserve(unpublished);
    assert(at >= 0, 'request ring full');
    writeRequest(requests.view, requestBytes, at, { id, plan: 7, tables, parameters });
    pending[id === CPU_REQUEST ? 0 : id & (capacity - 1)] = task;
    if (outstanding++ === 0) {
      worker.ref();
    }
    if (batch) {
      if (unpublished++ === 0) {
        queueMicrotask(flush);
      }
    } else {
      requests.publish();
    }
    arm();
    return task.promise;
  };
  return {
    run: (/** @type {AbortSignal} */ signal) => submit(++nextID & 0x7fffffff, signal),
    workerCPU: async (/** @type {AbortSignal} */ signal) =>
      /** @type {{ value: NodeJS.CpuUsage }} */ (await submit(CPU_REQUEST, signal)).value,
    close: () => worker.terminate(),
  };
}

const clients = {
  native: () => nativeClient(),
  manager: managerClient,
  post: postClient,
  ring: () => ringClient({ spin: 0, batch: false }),
  'ring-batch': () => ringClient({ spin: 0, batch: true }),
  'ring-spin': () => ringClient({ spin: 20_000, batch: true }),
};
assert(variant in clients, `unknown variant ${variant}`);
const lifetime = new AbortController();
const client = await clients[/** @type {keyof typeof clients} */ (variant)]();

/** Closed loop: keep `inflight` tasks outstanding until `total` have completed. */
async function loop(/** @type {number} */ total, /** @type {Float64Array | null} */ latencies) {
  let started = 0;
  const lane = async () => {
    while (started < total) {
      const index = started++;
      const begin = performance.now();
      await client.run(lifetime.signal);
      if (latencies !== null) {
        latencies[index] = performance.now() - begin;
      }
    }
  };
  await Promise.all(Array.from({ length: inflight }, lane));
}

await loop(Math.min(10_000, count), null);
const latencies = new Float64Array(count);
const workerBefore = await client.workerCPU(lifetime.signal);
const mainBefore = process.threadCpuUsage();
const processBefore = process.cpuUsage();
const wallBefore = performance.now();
await loop(count, latencies);
const wall = performance.now() - wallBefore;
const main = process.threadCpuUsage(mainBefore);
const total = process.cpuUsage(processBefore);
const workerAfter = await client.workerCPU(lifetime.signal);
lifetime.abort();
await client.close();

latencies.sort();
const perTask = (/** @type {number} */ micros) => Number((micros / count).toFixed(2));
console.log(
  JSON.stringify({
    variant,
    inflight,
    count,
    main_cpu_us: perTask(main.user + main.system),
    main_system_us: perTask(main.system),
    worker_cpu_us: perTask(
      workerAfter.user + workerAfter.system - workerBefore.user - workerBefore.system,
    ),
    process_cpu_us: perTask(total.user + total.system),
    wall_us: perTask(wall * 1000),
    latency_p50_us: Number((latencies[Math.floor(count / 2)] * 1000).toFixed(1)),
    latency_p99_us: Number((latencies[Math.floor(count * 0.99)] * 1000).toFixed(1)),
  }),
);
