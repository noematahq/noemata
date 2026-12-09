import { abortError } from '@noemata/std/abort.ts';
import { WorkerPoolError } from './worker_pool_error.ts';
import type {
  WorkerBackendBrowserOptions,
  WorkerBackendEvents,
  WorkerPoolBackend,
  WorkerPool,
  WorkerResources,
  WorkerSubmission,
} from './worker_pool_backend.ts';
import type {
  BrowserWorkerControl,
  BrowserWorkerInit,
  BrowserWorkerResponse,
} from './browser_worker_protocol.ts';
import type { TimedWorkerOutput } from './worker_task_timing.ts';
import type { WorkerChannel } from './worker_channel.ts';

/** Grace period for a cancelled task before its worker is terminated. */
export const CANCELLED_TASK_LIMIT_MS = 1_000;

/**
 * A task is released when it leaves the queue unstarted, when its worker
 * responds, or when its worker is terminated. A cancelled running task
 * settles at once and is released later.
 */
interface PendingTask {
  id: number;
  value: unknown;
  options: WorkerSubmission;
  /** Resolved, rejected, or rejected by its cancellation while a worker still runs it. */
  settled: boolean;
  /**
   * The numbers of the controls that the task's dispatch posted to the slot
   * that holds it, from `from` to before `to`; `null` until its dispatch ran.
   */
  dispatched: { from: number; to: number } | null;
  resolve(output: TimedWorkerOutput): void;
  reject(error: unknown): void;
  abort(): void;
}

interface Slot {
  worker: Worker;
  filename: string;
  ready: boolean;
  task: PendingTask | null;
  /** Retires the worker after `idle_timeout_ms` without a task. */
  idleTimer: ReturnType<typeof setTimeout> | null;
  /** Terminates the worker when its cancelled task runs past {@link CANCELLED_TASK_LIMIT_MS}. */
  cancelTimer: ReturnType<typeof setTimeout> | null;
  startupTimer: ReturnType<typeof setTimeout>;
  /** Disposed when the worker is terminated; `null` when the pool kind has no resource provider. */
  resources: WorkerResources | null;
  /** The number of controls posted to the worker, which numbers the next one. */
  controls: number;
  /** Aborted in `#remove`; its signal is the `signal` of {@link channel}. */
  lifetime: AbortController;
  /** Posts controls on the worker's message queue, ahead of every task started after them. */
  channel: WorkerChannel;
}

/** Module URLs must be emitted by the application's bundler, never built from runtime input. */
export const browserWorkerBackend: WorkerPoolBackend<WorkerBackendBrowserOptions> = (options) =>
  new BrowserWorkerPool(options);

/** Queued tasks run on a ready worker for their module; starting workers adds pool capacity. */
class BrowserWorkerPool implements WorkerPool {
  readonly #options: WorkerBackendBrowserOptions & WorkerBackendEvents;
  readonly #slots = new Set<Slot>();
  readonly #queue: PendingTask[] = [];
  #closed = false;
  #nextID = 0;
  #filename: string | null = null;

  constructor(options: WorkerBackendBrowserOptions & WorkerBackendEvents) {
    if (
      ('max_old_generation_size_mb' in options &&
        options.max_old_generation_size_mb !== undefined) ||
      ('max_young_generation_size_mb' in options &&
        options.max_young_generation_size_mb !== undefined)
    ) {
      throw new WorkerPoolError('Browser workers do not support per-worker heap limits');
    }
    this.#options = options;
  }

  register(filename: URL): void {
    this.#filename ??= filename.href;
    this.#maintainMinimum();
  }

  run(value: unknown, options: WorkerSubmission): Promise<TimedWorkerOutput> {
    if (this.#closed || options.signal.aborted) {
      options.release?.();
      return Promise.reject(abortError());
    }
    return new Promise((resolve, reject) => {
      const task: PendingTask = {
        id: ++this.#nextID,
        value,
        options,
        settled: false,
        dispatched: null,
        resolve,
        reject,
        abort: () => {
          const index = this.#queue.indexOf(task);
          if (index >= 0) {
            this.#queue.splice(index, 1);
            this.#drop(task, abortError());
          } else {
            const slot = [...this.#slots].find((candidate) => candidate.task === task);
            if (slot !== undefined) {
              this.#limitCancelled(slot);
            }
            this.#settle(task, { error: abortError() });
          }
          this.#pump();
        },
      };
      options.signal.addEventListener('abort', task.abort, { once: true });
      this.#queue.push(task);
      this.#pump();
    });
  }

  async destroy(): Promise<void> {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    for (const task of this.#queue.splice(0)) {
      this.#drop(task, abortError());
    }
    for (const slot of this.#slots) {
      if (slot.task !== null) {
        this.#settle(slot.task, { error: abortError() });
      }
      this.#remove(slot, abortError());
    }
    this.#options.onState();
  }

  state() {
    return {
      idle: [...this.#slots].filter((slot) => slot.task === null).length,
      threads: this.#slots.size,
      queued: this.#queue.length,
    };
  }

  #create(filename: string): Slot {
    const resources = this.#options.resources?.() ?? null;
    let worker: Worker | null = null;
    try {
      worker = new Worker(filename, { type: 'module' });
      if (resources !== null) {
        // Message order delivers the data before the worker's first task.
        worker.postMessage({ resources: resources.data } satisfies BrowserWorkerInit);
      }
    } catch (error) {
      worker?.terminate();
      resources?.dispose();
      throw error;
    }
    const lifetime = new AbortController();
    const slot: Slot = {
      worker,
      filename,
      ready: false,
      task: null,
      idleTimer: null,
      cancelTimer: null,
      resources,
      lifetime,
      controls: 0,
      channel: {
        signal: lifetime.signal,
        post: (control, value, transferList) => {
          if (!lifetime.signal.aborted) {
            worker.postMessage(
              { control, value, id: slot.controls } satisfies BrowserWorkerControl,
              [...transferList],
            );
            slot.controls++;
          }
        },
      },
      startupTimer: setTimeout(
        () => this.#fail(slot, new WorkerPoolError('Browser worker startup timed out')),
        30_000,
      ),
    };
    this.#slots.add(slot);
    const onMessage = (event: MessageEvent<BrowserWorkerResponse>) => {
      if (!this.#slots.has(slot)) {
        return;
      }
      const response = event.data;
      if ('controlError' in response) {
        this.#controlFailed(slot, response.controlError, response.control);
        return;
      }
      if ('ready' in response) {
        if (slot.ready) {
          this.#fail(slot, new WorkerPoolError('Duplicate worker ready response'));
          return;
        }
        clearTimeout(slot.startupTimer);
        slot.ready = true;
      } else if (slot.task !== null && response.id === slot.task.id) {
        // A cancelled task was settled when it was cancelled; its result is discarded.
        if (slot.task.settled && 'result' in response) {
          slot.task.options.discard(response.result);
        }
        this.#settle(slot.task, response);
        this.#detach(slot);
        if (slot.cancelTimer !== null) {
          clearTimeout(slot.cancelTimer);
          slot.cancelTimer = null;
        }
      } else {
        this.#fail(slot, new WorkerPoolError('Unexpected worker response'));
        return;
      }
      this.#pump();
    };
    worker.onmessage = onMessage;
    const onError: typeof worker.onerror = (event) => {
      event.preventDefault();
      this.#fail(slot, new WorkerPoolError(event.message || 'Failed to load browser worker'));
    };
    worker.onerror = onError;
    const onMessageError = () =>
      this.#fail(slot, new WorkerPoolError('Failed to decode worker response'));
    worker.onmessageerror = onMessageError;
    return slot;
  }

  /** Give a cancelled task time to finish, then terminate its worker if needed. */
  #limitCancelled(slot: Slot): void {
    slot.cancelTimer = setTimeout(() => {
      slot.cancelTimer = null;
      this.#remove(slot, abortError());
      this.#pump();
    }, CANCELLED_TASK_LIMIT_MS);
  }

  /**
   * Replaces a worker whose control `control` threw. The worker serves no
   * message after the control, so its task, which the pool posted after the
   * control, has not started. The task rejects with the control's error when
   * its own dispatch posted the control, because its next start would post
   * the same control, or when its buffers moved to the worker. Otherwise it
   * returns to the front of the queue.
   */
  #controlFailed(slot: Slot, error: unknown, control: number): void {
    const task = slot.task;
    const owned =
      task !== null &&
      task.dispatched !== null &&
      task.dispatched.from <= control &&
      control < task.dispatched.to;
    if (task !== null && !task.settled && !owned && task.options.transferList.length === 0) {
      slot.task = null;
      task.dispatched = null;
      this.#queue.unshift(task);
    } else if (task !== null) {
      this.#settle(task, { error });
    }
    this.#remove(slot, error);
    this.#pump();
  }

  #fail(slot: Slot, error: Error): void {
    if (!this.#slots.has(slot)) {
      return;
    }
    const task = slot.task;
    const initializing = !slot.ready;
    if (task !== null) {
      this.#settle(task, { error });
    }
    this.#remove(slot, error);
    if (initializing || task === null) {
      // A missing bundle/CSP failure cannot be repaired by an unbounded respawn loop.
      this.#options.onError(error);
    } else {
      this.#pump();
    }
  }

  /** Terminates a worker, releases its task, and aborts its channel with `reason`. */
  #remove(slot: Slot, reason: unknown): void {
    if (!this.#slots.has(slot)) {
      return;
    }
    clearTimeout(slot.startupTimer);
    for (const timer of [slot.idleTimer, slot.cancelTimer]) {
      if (timer !== null) {
        clearTimeout(timer);
      }
    }
    slot.worker.onmessage = null;
    slot.worker.onerror = null;
    slot.worker.onmessageerror = null;
    slot.worker.terminate();
    this.#slots.delete(slot);
    // The terminated worker's output for its task is never accepted.
    this.#detach(slot);
    slot.lifetime.abort(reason);
    slot.resources?.dispose();
  }

  /** Settles and releases a task that no worker holds. */
  #drop(task: PendingTask, error: unknown): void {
    this.#settle(task, { error });
    task.options.release?.();
  }

  /** Removes a slot's task after its worker responded or was terminated, and releases it. */
  #detach(slot: Slot): void {
    const task = slot.task;
    if (task !== null) {
      slot.task = null;
      task.options.release?.();
    }
  }

  #settle(
    task: PendingTask,
    response: { result: unknown; timing: TimedWorkerOutput['timing'] } | { error: unknown },
  ): void {
    if (task.settled) {
      return;
    }
    task.settled = true;
    task.options.signal.removeEventListener('abort', task.abort);
    if ('error' in response) {
      task.reject(response.error);
      return;
    }
    // Decode before the pool can terminate this worker and dispose its resources.
    try {
      task.resolve({ value: task.options.decode(response.result), timing: response.timing });
    } catch (error) {
      task.reject(error);
    }
  }

  #start(slot: Slot, task: PendingTask): void {
    if (slot.idleTimer !== null) {
      clearTimeout(slot.idleTimer);
      slot.idleTimer = null;
    }
    slot.task = task;
    try {
      // Controls that the dispatch posts precede the task in the worker's message queue.
      const from = slot.controls;
      task.options.dispatch?.(slot.channel);
      task.dispatched = { from, to: slot.controls };
      slot.worker.postMessage(
        { id: task.id, name: task.options.name, value: task.value },
        task.options.transferList,
      );
    } catch (error) {
      slot.task = null;
      this.#drop(task, error);
    }
  }

  #pump(): void {
    if (this.#closed) {
      return;
    }
    for (let index = 0; index < this.#queue.length;) {
      const task = this.#queue[index]!;
      const slot = [...this.#slots].find(
        (candidate) =>
          candidate.ready &&
          candidate.task === null &&
          candidate.filename === task.options.filename,
      );
      if (slot === undefined) {
        index += 1;
        continue;
      }
      this.#queue.splice(index, 1);
      this.#start(slot, task);
    }
    this.#grow();
    this.#maintainMinimum();
    for (const slot of this.#slots) {
      if (
        slot.ready &&
        slot.task === null &&
        slot.idleTimer === null &&
        this.#slots.size > this.#options.min_threads
      ) {
        slot.idleTimer = setTimeout(() => {
          slot.idleTimer = null;
          if (slot.task === null && this.#slots.size > this.#options.min_threads) {
            this.#remove(slot, abortError());
            this.#options.onState();
          }
        }, this.#options.idle_timeout_ms);
      }
    }
    this.#options.onState();
  }

  /**
   * Start a worker for each queued task that no starting worker will take, up to
   * `max_threads`, replacing an idle worker of another module at the limit.
   */
  #grow(): void {
    for (const filename of new Set(this.#queue.map((task) => task.options.filename))) {
      const queued = this.#queue.filter((task) => task.options.filename === filename).length;
      let starting = [...this.#slots].filter(
        (slot) => !slot.ready && slot.filename === filename,
      ).length;
      while (starting < queued) {
        if (this.#slots.size >= this.#options.max_threads) {
          const other = [...this.#slots].find(
            (slot) => slot.task === null && slot.filename !== filename,
          );
          if (other === undefined) {
            break;
          }
          this.#remove(other, abortError());
        }
        try {
          this.#create(filename);
        } catch (error) {
          this.#options.onError(
            error instanceof Error ? error : new WorkerPoolError(String(error)),
          );
          return;
        }
        starting += 1;
      }
    }
  }

  #maintainMinimum(): void {
    if (this.#closed || this.#filename === null) {
      return;
    }
    while (this.#slots.size < this.#options.min_threads) {
      try {
        this.#create(this.#filename);
      } catch (error) {
        this.#options.onError(error instanceof Error ? error : new WorkerPoolError(String(error)));
        return;
      }
    }
  }
}
