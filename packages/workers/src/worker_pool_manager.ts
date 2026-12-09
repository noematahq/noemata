import { abortError, isAbortError, onAbort } from '@noemata/std/abort.ts';
import {
  METER_SCOPE_WORKERS,
  errorTypeOf,
  withActiveSpan,
  recordException,
} from '@noemata/telemetry';
import {
  ATTR_ERROR_TYPE,
  ATTR_NOEMATA_WORKER_KIND,
  ATTR_NOEMATA_WORKER_MODE,
  ATTR_NOEMATA_WORKER_OUTCOME,
  ATTR_NOEMATA_WORKER_QUEUE_WAIT,
  ATTR_NOEMATA_WORKER_RUN,
} from '@noemata/telemetry/semconv';
import type {
  WorkerPool,
  WorkerPoolBackend,
  WorkerBackendBrowserOptions,
  WorkerBackendServerOptions,
  WorkerResourceProvider,
} from './worker_pool_backend.ts';
import type {
  WorkerPoolConfig,
  WorkerTask,
  WorkerTaskDefinition,
  WorkerTaskRegistry,
} from './worker_pool_types.ts';
import { WorkerPoolError } from './worker_pool_error.ts';
import { resolveWorkerKind } from './resolve_worker_kind.ts';
import {
  pendingTasks,
  recordPoolState,
  taskDuration,
  workerKindAttributes,
  type WorkerKindAttributes,
} from './worker_pool_telemetry.ts';
import { ThreadStatsRegistry } from './thread_stats_registry.ts';
import { epochNow, type WorkerTaskTiming } from './worker_task_timing.ts';
import { WorkerAdmission } from './worker_admission.ts';

interface ManagedKind {
  pool: WorkerPool | null;
  failure: Error | null;
  tasks: Set<string>;
  pending: Set<Promise<unknown>>;
  admission: WorkerAdmission;
  attributes: WorkerKindAttributes;
}

/**
 * Own one platform pool per kind. Disabled pools run inline; task definitions
 * choose whether a failed pool falls back inline or rejects.
 */
export class WorkerPoolManager<
  Options extends WorkerBackendBrowserOptions | WorkerBackendServerOptions =
    WorkerBackendServerOptions,
> implements WorkerTaskRegistry {
  readonly #config: WorkerPoolConfig<Options>;
  readonly #kinds = new Map<string, ManagedKind>();
  readonly #lifetime = new AbortController();
  readonly #owner: AbortSignal;
  readonly #backend: WorkerPoolBackend<Options>;
  readonly #resources: (kind: string) => WorkerResourceProvider | null;
  readonly #onAbort = (): void => {
    void this.destroy();
  };
  readonly #threadStats = new ThreadStatsRegistry();
  /** The signal controllers of unsettled tasks, aborted when the manager lifetime ends. */
  readonly #running = new Set<AbortController>();
  #closing = false;
  #closed: Promise<void> | null = null;

  /**
   * `resources` is called once for each kind whose pool starts workers. It
   * returns the provider of that kind's per-worker resources, or `null` when
   * the kind's workers have none.
   */
  constructor(
    config: WorkerPoolConfig<NoInfer<Options>>,
    options: {
      signal: AbortSignal;
      backend: WorkerPoolBackend<Options>;
      resources: (kind: string) => WorkerResourceProvider | null;
    },
  ) {
    this.#config = structuredClone(config);
    this.#owner = options.signal;
    this.#backend = options.backend;
    this.#resources = options.resources;
    const lifetime = this.#lifetime.signal;
    lifetime.addEventListener(
      'abort',
      () => {
        for (const scope of this.#running) {
          scope.abort(lifetime.reason);
        }
      },
      { once: true },
    );
    if (options.signal.aborted) {
      this.#closing = true;
      this.#lifetime.abort(options.signal.reason);
    } else {
      options.signal.addEventListener('abort', this.#onAbort, { once: true });
    }
  }

  /** Register named handlers in a kind; multiple handlers share the same pool. */
  register<Input, Output, WireInput, WireOutput>(
    kind: string,
    definition: WorkerTaskDefinition<Input, Output, WireInput, WireOutput>,
  ): WorkerTask<Input, Output> {
    this.#assertOpen();
    const managed = this.#getKind(kind);
    const key = `${definition.filename.href}#${definition.name}`;
    if (managed.tasks.has(key)) {
      throw new WorkerPoolError(`Worker task already registered: ${kind}/${key}`);
    }
    managed.tasks.add(key);
    managed.pool?.register(definition.filename);
    const { dispatch } = definition;
    const mode = () => (managed.pool === null ? 'inline' : 'worker');
    const full = () => managed.admission.full;
    return {
      // eslint-disable-next-line @noemata/eslint-plugin/no-object-literal-accessor -- one task per registration, kept for the manager's lifetime
      get mode() {
        return mode();
      },
      // eslint-disable-next-line @noemata/eslint-plugin/no-object-literal-accessor -- one task per registration, kept for the manager's lifetime
      get full() {
        return full();
      },
      run: async (input, options) => {
        const attributes = managed.attributes[mode()];
        return withActiveSpan(
          'worker.task',
          { scope: METER_SCOPE_WORKERS, attributes: attributes.task },
          async (span) => {
            this.#assertOpen();
            const started = performance.now();
            // A task signal that follows the caller and the manager lifetime.
            // The caller listener and the `#running` entry are removed when the
            // task settles. `#assertOpen` above guarantees the lifetime has not
            // ended, because the manager sets `#closing` before aborting it.
            const scope = new AbortController();
            const signal = scope.signal;
            const stopCaller = onAbort(options.signal, () => scope.abort(options.signal.reason));
            this.#running.add(scope);
            let outcome = 'rejected';
            let errorType: string | undefined;
            try {
              signal.throwIfAborted();
              const admission = managed.admission.acquire(signal, options.whenFull === 'wait');
              outcome = 'failed';
              // Record queue wait and task run durations on the active span.
              const recordTiming = (submittedAt: number, timing: WorkerTaskTiming): void => {
                span.setAttribute(
                  ATTR_NOEMATA_WORKER_QUEUE_WAIT,
                  Math.max(0, timing.startedAt - submittedAt) / 1000,
                );
                span.setAttribute(ATTR_NOEMATA_WORKER_RUN, timing.runMs / 1000);
              };
              const inline = async (submittedAt: number) => {
                const startedAt = epochNow();
                const result = await definition.inline(input, { signal });
                recordTiming(submittedAt, { startedAt, runMs: epochNow() - startedAt });
                signal.throwIfAborted();
                return result;
              };
              // Schedule admission before user code runs, including reentrant inline handlers.
              const running = Promise.resolve(admission).then(async (release) => {
                try {
                  signal.throwIfAborted();
                  const pool = managed.pool;
                  if (pool === null) {
                    if (managed.failure !== null && definition.failureMode === 'reject') {
                      throw new WorkerPoolError(`Worker kind ${kind} failed`, {
                        cause: managed.failure,
                      });
                    }
                    return await inline(epochNow());
                  }
                  const encoded = definition.encode(input);
                  const submittedAt = epochNow();
                  // The pool releases the encoded value once the task settles, and
                  // rejects a task whose signal is already aborted.
                  const submitted = pool.run(encoded.value, {
                    filename: definition.filename.href,
                    name: definition.name,
                    transferList: [...encoded.transferList],
                    signal,
                    release: encoded.release,
                    // The registered codec defines the wire type for this task.
                    decode: (value) => definition.decode(value as WireOutput, input),
                    discard: (value) => definition.discard(value as WireOutput),
                    dispatch: dispatch === null ? null : (worker) => dispatch(input, worker),
                  });
                  let output: Awaited<typeof submitted>;
                  try {
                    output = await submitted;
                  } catch (error) {
                    if (
                      managed.pool === pool ||
                      signal.aborted ||
                      definition.failureMode === 'reject'
                    ) {
                      throw error;
                    }
                    // The pool failed under this task; the kind now runs tasks here.
                    span.setAttribute(ATTR_NOEMATA_WORKER_MODE, 'inline');
                    return await inline(submittedAt);
                  }
                  recordTiming(submittedAt, output.timing);
                  signal.throwIfAborted();
                  // The pool resolves the task with the decoded output.
                  return output.value as Output;
                } finally {
                  release();
                }
              });
              managed.pending.add(running);
              pendingTasks.add(1, attributes.task);
              try {
                const result = await running;
                outcome = 'completed';
                return result;
              } finally {
                managed.pending.delete(running);
                pendingTasks.add(-1, attributes.task);
              }
            } catch (error) {
              if (signal.aborted || isAbortError(error)) {
                outcome = 'cancelled';
                throw abortError();
              }
              errorType = errorTypeOf(error);
              throw error;
            } finally {
              stopCaller();
              this.#running.delete(scope);
              span.setAttribute(ATTR_NOEMATA_WORKER_OUTCOME, outcome);
              taskDuration.record(
                (performance.now() - started) / 1000,
                outcome === 'completed'
                  ? attributes.completed
                  : {
                      ...attributes.task,
                      [ATTR_NOEMATA_WORKER_OUTCOME]: outcome,
                      ...(errorType === undefined ? {} : { [ATTR_ERROR_TYPE]: errorType }),
                    },
              );
            }
          },
        );
      },
    };
  }

  /** Stop admission and drain accepted tasks. Owner cancellation still terminates worker tasks. */
  close(): Promise<void> {
    this.#closing = true;
    this.#closed ??= this.#finish();
    return this.#closed;
  }

  /** Cancel work on shutdown; inline handlers must cooperate with their signal. */
  async destroy(): Promise<void> {
    this.#closing = true;
    // Stop backend admission before cancellation can trigger replacement workers.
    const destroying = [...this.#kinds.values()].map(({ pool }) => pool?.destroy());
    this.#lifetime.abort();
    await Promise.allSettled(destroying);
    await this.close();
  }

  async #finish(): Promise<void> {
    await Promise.allSettled([...this.#kinds.values()].flatMap(({ pending }) => [...pending]));
    await Promise.allSettled([...this.#kinds.values()].map(({ pool }) => pool?.destroy()));
    for (const { attributes, pool } of this.#kinds.values()) {
      recordPoolState(attributes, pool);
    }
    this.#owner.removeEventListener('abort', this.#onAbort);
    this.#lifetime.abort();
  }

  #assertOpen(): void {
    if (this.#closing) {
      throw new WorkerPoolError('WorkerPoolManager is closed');
    }
  }

  #getKind(kind: string): ManagedKind {
    const existing = this.#kinds.get(kind);
    if (existing !== undefined) {
      return existing;
    }
    const { settings, options: config } = resolveWorkerKind(this.#config, kind, 'workers');
    const managed: ManagedKind = {
      pool: null,
      failure: null,
      tasks: new Set(),
      pending: new Set(),
      admission: new WorkerAdmission(config.max_threads + config.max_queue),
      attributes: workerKindAttributes(kind),
    };
    this.#kinds.set(kind, managed);
    // A backend can report a failure while it is still being created.
    let failed = false;
    // State reports describe the reporting pool, including after its retirement.
    let reporting: WorkerPool | null = null;
    const pool = config.enabled
      ? this.#backend({
          ...settings,
          ...config,
          kind,
          resources: this.#resources(kind),
          onThreadStats: (sample) => this.#threadStats.record(sample),
          onThreadExit: (threadId) => this.#threadStats.retire(threadId),
          onError: (error) => {
            recordException(error, METER_SCOPE_WORKERS, { [ATTR_NOEMATA_WORKER_KIND]: kind });
            failed = true;
            managed.failure = error;
            this.#retire(managed);
          },
          onState: () => recordPoolState(managed.attributes, reporting),
        })
      : null;
    reporting = pool;
    if (pool !== null && failed) {
      void pool.destroy();
    } else {
      managed.pool = pool;
    }
    recordPoolState(managed.attributes, managed.pool);
    return managed;
  }

  /** Stop a failed pool and apply each task definition's failure policy on subsequent runs. */
  #retire(managed: ManagedKind): void {
    const pool = managed.pool;
    if (pool === null) {
      return;
    }
    managed.pool = null;
    void pool.destroy();
    recordPoolState(managed.attributes, null);
  }
}
