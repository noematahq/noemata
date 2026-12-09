import {
  MessageChannel,
  Worker,
  receiveMessageOnPort,
  type MessagePort,
} from 'node:worker_threads';
import { abortError } from '@noemata/std/abort.ts';
import { WorkerPoolError } from './worker_pool_error.ts';
import { isThreadStatsSample } from './thread_stats_protocol.ts';
import { SharedRecordRing } from './shared_record_ring.ts';
import {
  COMPLETION_ID,
  COMPLETION_RECORD_BYTES,
  COMPLETION_RUN_MS,
  COMPLETION_STARTED_AT,
  COMPLETION_STATUS,
  REQUEST_CONTROL,
  REQUEST_ID,
  REQUEST_KIND,
  REQUEST_RECORD_BYTES,
  REQUEST_TASK,
  requestState,
  STATUS_CONTROL_ERROR,
  STATUS_RESULT,
  STATUS_SKIPPED,
  TASK_CANCELLED,
  TASK_QUEUED,
  type NativeWorkerData,
  type NativeWorkerMessage,
  type NativeWorkerPayload,
} from './native_worker_ring.ts';
import type { TimedWorkerOutput } from './worker_task_timing.ts';
import type { WorkerChannel } from './worker_channel.ts';
import type {
  WorkerBackendServerOptions,
  WorkerBackendEvents,
  WorkerPoolBackend,
  WorkerPool,
  WorkerResources,
  WorkerSubmission,
} from './worker_pool_backend.ts';

/** Startup covers module loading; a worker that is not ready by then fails the pool. */
const STARTUP_TIMEOUT_MS = 30_000;

/**
 * Maximum number of tasks a busy worker can hold, including its running task,
 * and the most controls one `dispatch` may post.
 * With one worker, 16 tasks in flight, and 40 µs of other main-thread work per
 * result, depth 8 drained more completions per wake and used 8.6 µs of
 * main-thread CPU per task, against 9.8 µs at depth 4 and 11.7 µs at depth 2.
 */
export const RING_DEPTH = 8;

/**
 * Capacity for request records awaiting completion and completion records
 * awaiting drain. Tasks take at most {@link RING_DEPTH} records, and controls
 * take the rest.
 */
const RING_CAPACITY = RING_DEPTH * 2;

/** A control of a slot's `WorkerChannel` that waits for a free request record. */
interface Control {
  name: string;
  value: unknown;
  transferList: readonly ArrayBuffer[];
  /** The ID of the task whose dispatch posted the control, or `0` for a control posted outside a dispatch. */
  owner: number;
}

interface Task {
  id: number;
  value: unknown;
  submission: WorkerSubmission;
  /** Ring holding the task, or `null` while it waits in the pool queue. */
  slot: Slot | null;
  /** Byte offset of the task's request record in `slot.requests`. */
  record: number;
  resolve(output: TimedWorkerOutput): void;
  reject(error: unknown): void;
  abort(): void;
}

interface Slot {
  worker: Worker;
  threadId: number;
  filename: string;
  ready: boolean;
  requests: SharedRecordRing;
  completions: SharedRecordRing;
  payloads: MessagePort;
  results: MessagePort;
  /** Unsettled tasks in ring order; only the first task can be running. */
  tasks: Task[];
  /**
   * Request records without a drained completion record, including those of
   * cancelled tasks the worker has not skipped yet and of controls.
   */
  records: number;
  /**
   * The queue of controls posted while all {@link RING_CAPACITY} request
   * records were outstanding, in post order. Owned by the slot, one per slot,
   * and bounded by the controls posted while the ring is full. It is written
   * to the ring whenever a drain frees records, so it is empty whenever
   * fewer than {@link RING_CAPACITY} records are outstanding and a task
   * never starts ahead of it. Cleared when the slot stops.
   */
  backlog: Control[];
  /** Aborted in `#stop` and `#exited`; its signal is the `signal` of {@link channel}. */
  lifetime: AbortController;
  channel: WorkerChannel;
  /** A completion wait is pending. */
  armed: boolean;
  onWake: () => void;
  /** A terminating thread still counts against capacity until its exit event. */
  stopping: { reason: unknown } | null;
  /** Disposed after the thread exits; `null` when the pool kind has no resource provider. */
  resources: WorkerResources | null;
  startupTimer: ReturnType<typeof setTimeout>;
  idleTimer: ReturnType<typeof setTimeout> | null;
  exited: Promise<void>;
}

/** Node `worker_threads` pool for entries that call `serveNativeWorker`. */
export const nativeWorkerBackend: WorkerPoolBackend<WorkerBackendServerOptions> = (options) =>
  new NativeWorkerPool(options);

function isIdle(slot: Slot): boolean {
  return slot.ready && slot.tasks.length === 0 && slot.stopping === null;
}

function clearIdleTimer(slot: Slot): void {
  if (slot.idleTimer !== null) {
    clearTimeout(slot.idleTimer);
    slot.idleTimer = null;
  }
}

/**
 * Marks a task in a ring cancelled unless the worker started it first, and
 * returns whether it did. A record stays in place until its completion is
 * drained, so `task.record` still holds the task's record.
 */
function claim(task: Task, slot: Slot): boolean {
  const state = requestState(task.record);
  return (
    Atomics.compareExchange(slot.requests.words, state, TASK_QUEUED, TASK_CANCELLED) === TASK_QUEUED
  );
}

class NativeWorkerPool implements WorkerPool {
  readonly #options: WorkerBackendServerOptions & WorkerBackendEvents;
  readonly #slots = new Set<Slot>();
  readonly #queue: Task[] = [];
  #filename: string | null = null;
  #nextID = 0;
  /** The task whose `dispatch` runs, and the slot it starts on; `null` outside a dispatch. */
  #dispatching: { task: Task; slot: Slot } | null = null;
  #closed: Promise<void> | null = null;

  constructor(options: WorkerBackendServerOptions & WorkerBackendEvents) {
    this.#options = options;
  }

  register(filename: URL): void {
    if (this.#closed !== null) {
      throw new WorkerPoolError('Native worker pool is closed');
    }
    this.#filename ??= filename.href;
    this.#pump();
  }

  run(value: unknown, submission: WorkerSubmission): Promise<TimedWorkerOutput> {
    if (this.#closed !== null || submission.signal.aborted) {
      submission.release?.();
      return Promise.reject(abortError());
    }
    let admitted = this.#queue.length;
    for (const slot of this.#slots) {
      admitted += slot.tasks.length;
    }
    if (admitted >= this.#options.max_threads + this.#options.max_queue) {
      submission.release?.();
      return Promise.reject(new WorkerPoolError('Native worker queue is full'));
    }
    return new Promise((resolve, reject) => {
      const task: Task = {
        // IDs skip 0, which the record of a control posted outside a dispatch carries.
        id: (this.#nextID = (this.#nextID % 0xffff_ffff) + 1),
        value,
        submission,
        slot: null,
        record: 0,
        resolve,
        reject,
        abort: () => this.#cancel(task),
      };
      submission.signal.addEventListener('abort', task.abort, { once: true });
      this.#queue.push(task);
      this.#pump();
    });
  }

  destroy(): Promise<void> {
    return this.#close(abortError());
  }

  state() {
    let idle = 0;
    let queued = this.#queue.length;
    for (const slot of this.#slots) {
      if (isIdle(slot)) {
        idle++;
      } else if (slot.tasks.length > 1) {
        queued += slot.tasks.length - 1;
      }
    }
    return { idle, threads: this.#slots.size, queued };
  }

  #findSlot(predicate: (slot: Slot) => boolean): Slot | undefined {
    for (const slot of this.#slots) {
      if (predicate(slot)) {
        return slot;
      }
    }
    return undefined;
  }

  #countSlots(predicate: (slot: Slot) => boolean): number {
    let count = 0;
    for (const slot of this.#slots) {
      if (predicate(slot)) {
        count++;
      }
    }
    return count;
  }

  /**
   * Decodes a result before settling and releasing its task. Callers settle a
   * task only when its worker has not started it, has finished it, or has
   * exited.
   */
  #settle(task: Task, response: { error: unknown } | TimedWorkerOutput): void {
    task.submission.signal.removeEventListener('abort', task.abort);
    task.slot = null;
    if ('error' in response) {
      task.reject(response.error);
    } else {
      try {
        task.resolve({ value: task.submission.decode(response.value), timing: response.timing });
      } catch (error) {
        task.reject(error);
      }
    }
    task.submission.release?.();
  }

  /** Removes a queued task, skips a ring-waiting task, or terminates a running task's worker. */
  #cancel(task: Task): void {
    const slot = task.slot;
    if (slot === null) {
      const index = this.#queue.indexOf(task);
      if (index >= 0) {
        this.#queue.splice(index, 1);
        this.#settle(task, { error: abortError() });
        this.#pump();
      }
      return;
    }
    // A task that finished already settles from its completion record.
    this.#drain(slot);
    if (task.slot !== slot) {
      this.#pump();
      return;
    }
    if (claim(task, slot)) {
      slot.tasks.splice(slot.tasks.indexOf(task), 1);
      this.#settle(task, { error: abortError() });
      this.#pump();
      return;
    }
    this.#stop(slot, abortError());
  }

  #close(reason: unknown): Promise<void> {
    if (this.#closed !== null) {
      return this.#closed;
    }
    this.#closed = Promise.all([...this.#slots].map((slot) => slot.exited)).then(() => undefined);
    for (const task of this.#queue.splice(0)) {
      this.#settle(task, { error: reason });
    }
    for (const slot of this.#slots) {
      this.#stop(slot, reason);
    }
    return this.#closed;
  }

  /** Terminates a worker and returns its unstarted tasks to the queue while the pool remains open. */
  #stop(slot: Slot, reason: unknown): void {
    if (slot.stopping !== null) {
      return;
    }
    slot.stopping = { reason };
    slot.backlog.length = 0;
    clearTimeout(slot.startupTimer);
    clearIdleTimer(slot);
    if (this.#closed === null) {
      this.#queue.unshift(...this.#reclaim(slot));
    }
    slot.worker.ref();
    void slot.worker.terminate().catch((error: unknown) => this.#fatal(error));
    slot.lifetime.abort(reason);
    this.#options.onState();
  }

  /** Removes the tasks of a slot's ring that its worker has not started. */
  #reclaim(slot: Slot): Task[] {
    const reclaimed: Task[] = [];
    slot.tasks = slot.tasks.filter((task) => {
      if (!claim(task, slot)) {
        return true;
      }
      task.slot = null;
      reclaimed.push(task);
      return false;
    });
    return reclaimed;
  }

  #fatal(error: unknown): void {
    if (this.#closed !== null) {
      return;
    }
    void this.#close(error);
    this.#options.onError(error instanceof Error ? error : new WorkerPoolError(String(error)));
  }

  /** A failure outside a task fails the pool; a failure during a task replaces its worker. */
  #fail(slot: Slot, error: unknown): void {
    if (slot.stopping !== null || !this.#slots.has(slot)) {
      return;
    }
    if (!slot.ready || slot.tasks.length === 0) {
      this.#fatal(error);
    } else {
      this.#stop(slot, error);
    }
  }

  #create(filename: string): void {
    const requests = SharedRecordRing.create(RING_CAPACITY, REQUEST_RECORD_BYTES);
    const completions = SharedRecordRing.create(RING_CAPACITY, COMPLETION_RECORD_BYTES);
    const resources = this.#options.resources?.() ?? null;
    const payloads = new MessageChannel();
    const results = new MessageChannel();
    let worker: Worker;
    try {
      worker = new Worker(new URL(filename), {
        workerData: {
          kind: this.#options.kind,
          requests: requests.buffer,
          completions: completions.buffer,
          payloads: payloads.port2,
          results: results.port2,
          resources: resources === null ? null : resources.data,
        } satisfies NativeWorkerData,
        transferList: [payloads.port2, results.port2],
        resourceLimits: {
          ...(this.#options.max_old_generation_size_mb === undefined
            ? {}
            : { maxOldGenerationSizeMb: this.#options.max_old_generation_size_mb }),
          ...(this.#options.max_young_generation_size_mb === undefined
            ? {}
            : { maxYoungGenerationSizeMb: this.#options.max_young_generation_size_mb }),
        },
      });
    } catch (error) {
      payloads.port1.close();
      results.port1.close();
      resources?.dispose();
      throw error;
    }
    let onExit!: () => void;
    const lifetime = new AbortController();
    const slot: Slot = {
      worker,
      threadId: worker.threadId,
      filename,
      ready: false,
      requests,
      completions,
      payloads: payloads.port1,
      results: results.port1,
      tasks: [],
      records: 0,
      backlog: [],
      lifetime,
      channel: {
        signal: lifetime.signal,
        post: (name, value, transferList) =>
          this.#post(slot, {
            name,
            value,
            transferList,
            owner: this.#dispatching?.slot === slot ? this.#dispatching.task.id : 0,
          }),
      },
      armed: false,
      onWake: () => this.#onWake(slot),
      stopping: null,
      resources,
      idleTimer: null,
      startupTimer: setTimeout(
        () => this.#fail(slot, new WorkerPoolError('Native worker startup timed out')),
        STARTUP_TIMEOUT_MS,
      ).unref(),
      exited: new Promise<void>((resolve) => {
        onExit = resolve;
      }),
    };
    this.#slots.add(slot);
    worker.on('error', (error) => this.#fail(slot, error));
    worker.on('messageerror', (error) => this.#fail(slot, error));
    worker.on('message', (message: NativeWorkerMessage) => {
      if (slot.stopping !== null) {
        return;
      }
      if (isThreadStatsSample(message)) {
        this.#options.onThreadStats(message);
      } else if ('ready' in message && !slot.ready) {
        clearTimeout(slot.startupTimer);
        slot.ready = true;
        this.#pump();
      } else {
        this.#fail(slot, new WorkerPoolError('Unexpected native worker message'));
      }
    });
    worker.once('exit', (code) => this.#exited(slot, code, onExit));
  }

  /**
   * Settles the tasks the worker finished, returns the tasks it did not start
   * to the pool queue, and rejects the task it was running.
   */
  #exited(slot: Slot, code: number, onExit: () => void): void {
    clearTimeout(slot.startupTimer);
    clearIdleTimer(slot);
    this.#slots.delete(slot);
    const failure =
      slot.stopping?.reason ?? new WorkerPoolError(`Native worker exited with code ${code}`);
    let reclaimed: Task[] = [];
    if (this.#closed === null) {
      this.#drain(slot);
      reclaimed = this.#reclaim(slot);
    }
    const running = slot.tasks.splice(0);
    for (const task of running) {
      this.#settle(task, { error: failure });
    }
    slot.payloads.close();
    slot.results.close();
    slot.lifetime.abort(failure);
    slot.resources?.dispose();
    // Resolves this thread's own pending completion wait.
    slot.completions.wake();
    this.#options.onThreadExit(slot.threadId);
    onExit();
    this.#queue.unshift(...reclaimed);
    if (slot.stopping === null && (!slot.ready || running.length === 0)) {
      this.#fatal(failure);
    }
    this.#pump();
  }

  /**
   * Calls the task's `dispatch` with the slot's channel, then writes the task
   * behind the controls it posted. A slot takes a task only while it has
   * fewer than {@link RING_DEPTH} records outstanding, so its backlog is
   * empty, and the ring has room for the task after at most
   * {@link RING_DEPTH} controls.
   */
  #start(slot: Slot, task: Task): void {
    clearIdleTimer(slot);
    slot.worker.ref();
    const { requests } = slot;
    try {
      this.#dispatching = { task, slot };
      try {
        task.submission.dispatch?.(slot.channel);
      } finally {
        this.#dispatching = null;
      }
      if (slot.records >= RING_CAPACITY) {
        throw new WorkerPoolError(
          `A native worker task posted more than ${RING_DEPTH} controls in its dispatch`,
        );
      }
      slot.payloads.postMessage(
        { name: task.submission.name, value: task.value } satisfies NativeWorkerPayload,
        task.submission.transferList,
      );
    } catch (error) {
      // A dispatch that throws or a value that cannot be cloned rejects its task; the worker stays healthy.
      this.#settle(task, { error });
      return;
    }
    const at = requests.reserve();
    requests.view.setUint32(at + REQUEST_ID, task.id, true);
    requests.view.setUint32(at + REQUEST_KIND, REQUEST_TASK, true);
    Atomics.store(requests.words, requestState(at), TASK_QUEUED);
    requests.publish();
    task.slot = slot;
    task.record = at;
    slot.tasks.push(task);
    slot.records++;
    this.#arm(slot);
  }

  /**
   * Writes a control of the slot's channel to its request ring, or queues it
   * in the backlog while the ring is full. Neither refs the thread nor
   * touches its idle timer.
   */
  #post(slot: Slot, control: Control): void {
    if (slot.lifetime.signal.aborted) {
      return;
    }
    if (slot.backlog.length > 0 || slot.records >= RING_CAPACITY) {
      slot.backlog.push(control);
      return;
    }
    this.#writeControl(slot, control);
    this.#arm(slot);
  }

  /** Posts a control's payload and publishes its record; throws when the value cannot be cloned. */
  #writeControl(slot: Slot, control: Control): void {
    const { requests } = slot;
    slot.payloads.postMessage(
      { name: control.name, value: control.value } satisfies NativeWorkerPayload,
      [...control.transferList],
    );
    const at = requests.reserve();
    requests.view.setUint32(at + REQUEST_ID, control.owner, true);
    requests.view.setUint32(at + REQUEST_KIND, REQUEST_CONTROL, true);
    Atomics.store(requests.words, requestState(at), TASK_QUEUED);
    requests.publish();
    slot.records++;
  }

  /**
   * Writes backlogged controls while the ring has free records. A control
   * that cannot be cloned there stops the slot, because its post returned.
   */
  #flush(slot: Slot): void {
    while (slot.backlog.length > 0 && slot.records < RING_CAPACITY) {
      try {
        this.#writeControl(slot, slot.backlog.shift()!);
      } catch (error) {
        this.#stop(slot, error);
        return;
      }
    }
  }

  /** Waits for the slot's next completion record while it has records outstanding. */
  #arm(slot: Slot): void {
    if (slot.armed || slot.records === 0 || slot.stopping !== null) {
      return;
    }
    slot.armed = true;
    const wait = slot.completions.waitAsync();
    if (wait === null) {
      queueMicrotask(slot.onWake);
    } else {
      void wait.then(slot.onWake);
    }
  }

  #onWake(slot: Slot): void {
    slot.armed = false;
    if (slot.stopping !== null || !this.#slots.has(slot)) {
      return;
    }
    slot.completions.unpark();
    this.#drain(slot);
    this.#pump();
  }

  /**
   * Settles every task whose completion record the worker has published, and
   * writes backlogged controls into the records it frees. A control that
   * threw stops the slot.
   */
  #drain(slot: Slot): void {
    const { completions, results } = slot;
    const { view } = completions;
    for (let at = completions.peek(); at >= 0; at = completions.peek()) {
      const id = view.getUint32(at + COMPLETION_ID, true);
      const status = view.getUint32(at + COMPLETION_STATUS, true);
      const startedAt = view.getFloat64(at + COMPLETION_STARTED_AT, true);
      const runMs = view.getFloat64(at + COMPLETION_RUN_MS, true);
      completions.consume();
      slot.records--;
      if (status === STATUS_SKIPPED) {
        continue;
      }
      const message: unknown = receiveMessageOnPort(results)?.message;
      if (status === STATUS_CONTROL_ERROR) {
        // The worker runs nothing after a control that threw.
        if (this.#slots.has(slot)) {
          this.#controlFailed(slot, id, message);
        }
        return;
      }
      const task = slot.tasks[0];
      if (task?.id !== id) {
        this.#fail(slot, new WorkerPoolError('Unexpected native worker completion'));
        return;
      }
      slot.tasks.shift();
      if (task.submission.signal.aborted) {
        if (status === STATUS_RESULT) {
          task.submission.discard(message);
        }
        this.#settle(task, { error: abortError() });
      } else if (status === STATUS_RESULT) {
        this.#settle(task, { value: message, timing: { startedAt, runMs } });
      } else {
        this.#settle(task, { error: message });
      }
    }
    if (slot.stopping === null && this.#slots.has(slot)) {
      this.#flush(slot);
    }
  }

  /**
   * Stops a slot whose control threw. The task whose dispatch posted the
   * control rejects with the control's error, because its next start would
   * post the same control; the other tasks of the ring return to the queue.
   */
  #controlFailed(slot: Slot, owner: number, error: unknown): void {
    const at = owner === 0 ? -1 : slot.tasks.findIndex((task) => task.id === owner);
    if (at >= 0 && claim(slot.tasks[at]!, slot)) {
      const [task] = slot.tasks.splice(at, 1);
      this.#settle(task!, { error });
    }
    this.#stop(slot, error);
  }

  #pump(): void {
    if (this.#closed !== null) {
      this.#options.onState();
      return;
    }
    this.#dispatch();
    this.#rebalance();
    try {
      this.#spawnForQueue();
      while (this.#filename !== null && this.#slots.size < this.#options.min_threads) {
        this.#create(this.#filename);
      }
    } catch (error) {
      this.#fatal(error);
      return;
    }
    const retires = this.#slots.size > this.#options.min_threads;
    for (const slot of this.#slots) {
      this.#arm(slot);
      if (isIdle(slot)) {
        slot.worker.unref();
        if (retires && slot.idleTimer === null) {
          slot.idleTimer = setTimeout(() => {
            slot.idleTimer = null;
            const live = this.#countSlots((candidate) => candidate.stopping === null);
            if (live > this.#options.min_threads && isIdle(slot)) {
              this.#stop(slot, abortError());
            }
          }, this.#options.idle_timeout_ms).unref();
        }
      }
    }
    this.#options.onState();
  }

  /** Starts queued tasks in order; a task without an available worker blocks later tasks of its entry. */
  #dispatch(): void {
    if (this.#queue.length === 0) {
      return;
    }
    let blocked: Set<string> | null = null;
    for (let index = 0; index < this.#queue.length;) {
      const task = this.#queue[index]!;
      const { filename } = task.submission;
      const slot = blocked?.has(filename) ? undefined : this.#target(task);
      if (slot === undefined) {
        (blocked ??= new Set()).add(filename);
        index++;
      } else {
        this.#queue.splice(index, 1);
        this.#start(slot, task);
      }
    }
  }

  /** Moves the last waiting task from the fullest ring to each idle worker of the same entry. */
  #rebalance(): void {
    if (this.#slots.size < 2) {
      return;
    }
    for (const idle of this.#slots) {
      if (!isIdle(idle) || idle.records >= RING_DEPTH) {
        continue;
      }
      let source: Slot | undefined;
      for (const slot of this.#slots) {
        if (
          slot.filename === idle.filename &&
          slot.stopping === null &&
          slot.tasks.length > 1 &&
          (source === undefined || slot.tasks.length > source.tasks.length)
        ) {
          source = slot;
        }
      }
      const task = source?.tasks.at(-1);
      if (source !== undefined && task !== undefined && claim(task, source)) {
        source.tasks.pop();
        this.#start(idle, task);
      }
    }
  }

  /** Finds an idle worker, or a busy worker with the fewest tasks when no thread can start. */
  #target(task: Task): Slot | undefined {
    const { filename, transferList } = task.submission;
    let queues = transferList.length === 0 && this.#slots.size >= this.#options.max_threads;
    let target: Slot | undefined;
    for (const slot of this.#slots) {
      if (!slot.ready || slot.stopping !== null) {
        queues = false;
      } else if (slot.tasks.length === 0) {
        if (slot.filename === filename && slot.records < RING_DEPTH) {
          return slot;
        }
        queues = false;
      } else if (
        slot.filename === filename &&
        slot.records < RING_DEPTH &&
        (target === undefined || slot.tasks.length < target.tasks.length)
      ) {
        target = slot;
      }
    }
    return queues ? target : undefined;
  }

  /**
   * Start one worker for each queued task that no starting worker covers. At
   * the thread limit, retire an idle worker of another entry to make room.
   */
  #spawnForQueue(): void {
    if (this.#queue.length === 0) {
      return;
    }
    const waitingByFilename = new Map<string, number>();
    for (const {
      submission: { filename },
    } of this.#queue) {
      waitingByFilename.set(filename, (waitingByFilename.get(filename) ?? 0) + 1);
    }
    for (const [filename, waiting] of waitingByFilename) {
      let starting = this.#countSlots(
        (slot) => !slot.ready && slot.stopping === null && slot.filename === filename,
      );
      while (starting < waiting) {
        if (this.#slots.size >= this.#options.max_threads) {
          const other = this.#findSlot((slot) => isIdle(slot) && slot.filename !== filename);
          if (other !== undefined) {
            this.#stop(other, abortError());
          }
          break;
        }
        this.#create(filename);
        starting++;
      }
    }
  }
}
