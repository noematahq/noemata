import type { ThreadStatsSample } from './thread_stats_protocol.ts';
import type { TimedWorkerOutput } from './worker_task_timing.ts';
import type { WorkerChannel } from './worker_channel.ts';

/** Platform-neutral transport supports owned ArrayBuffers on both runtimes. */
export interface WorkerSubmission {
  filename: string;
  name: string;
  transferList: ArrayBuffer[];
  signal: AbortSignal;
  /**
   * The pool calls `release` exactly once for every `run` call, including a
   * call it rejects at once, under the guarantee of
   * `WorkerEncodedInput.release`. `null` means nothing to release.
   */
  release: (() => void) | null;
  /**
   * Decodes a worker result before the pool releases the task or disposes the
   * sending worker's resources. The task resolves with the returned value, or
   * rejects if `decode` throws.
   */
  decode: (value: unknown) => unknown;
  /**
   * The pool calls `discard` exactly once for each result value it received
   * from a worker and does not resolve the task with, before it calls
   * `release`: the task was cancelled after its worker finished it.
   */
  discard: (value: unknown) => void;
  /**
   * Called under the guarantee of `WorkerTaskDefinition.dispatch` with the
   * worker that receives the task, before the pool sends it there; `null`
   * means the task needs nothing of its worker.
   */
  dispatch: ((worker: WorkerChannel) => void) | null;
}

interface WorkerPoolState {
  idle: number;
  threads: number;
  queued: number;
}

export interface WorkerPool {
  register(filename: URL): void;
  /** Resolves with the task's output and when and for how long the worker ran it. */
  run(value: unknown, options: WorkerSubmission): Promise<TimedWorkerOutput>;
  destroy(): Promise<void>;
  /** Cheap: read on every task and pool event. */
  state(): WorkerPoolState;
}

export interface WorkerBackendCommonOptions {
  min_threads: number;
  max_threads: number;
  max_queue: number;
  idle_timeout_ms: number;
}

/** Dedicated Web Workers have no per-isolate heap-limit API. */
export type WorkerBackendBrowserOptions = WorkerBackendCommonOptions;

/** Node backends apply the optional V8 heap limits to each worker thread. */
export interface WorkerBackendServerOptions extends WorkerBackendCommonOptions {
  /** `resourceLimits.maxOldGenerationSizeMb` of each worker, in MiB. */
  max_old_generation_size_mb?: number;
  /** V8 young-generation heap limit for each worker thread, in MiB. */
  max_young_generation_size_mb?: number;
}

/** Values a pool owner gives one worker for its lifetime. */
export interface WorkerResources {
  /**
   * A structured-cloneable value delivered to the worker before its first
   * task. The worker entry reads it through the entry factory it passes to
   * `serveNativeWorker` or `serveBrowserWorker`.
   */
  data: unknown;
  /**
   * Called exactly once after the worker is gone: a native thread has exited
   * and its ports are closed, and a browser worker has been terminated but may
   * still run briefly. Also called at once when the worker could not be
   * created. The pool calls it before it creates a replacement worker. It must
   * not throw.
   */
  dispose(): void;
}

/** Creates the resources of each worker a pool creates. */
export type WorkerResourceProvider = () => WorkerResources;

export interface WorkerBackendEvents {
  /** The pool kind, handed to each thread so its runtime samples name it. */
  kind: string;
  /** Called for each worker the pool creates; `null` when the kind's workers have no resources. */
  resources: WorkerResourceProvider | null;
  onState(): void;
  onError(error: Error): void;
  /** A worker thread's runtime sample; Node backends only. */
  onThreadStats(sample: ThreadStatsSample): void;
  /** The pool ended a thread; Node backends only. */
  onThreadExit(threadId: number): void;
}

/** Factory for a platform-specific worker pool. */
export type WorkerPoolBackend<
  Options extends WorkerBackendBrowserOptions | WorkerBackendServerOptions,
> = (options: WorkerBackendCommonOptions & Partial<Options> & WorkerBackendEvents) => WorkerPool;
