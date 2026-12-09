import type {
  WorkerBackendBrowserOptions,
  WorkerBackendServerOptions,
} from './worker_pool_backend.ts';
import type { WorkerChannel } from './worker_channel.ts';

/** Pool configuration is immutable for the manager's lifetime. Limits apply per kind. */
export type WorkerKindConfig<
  Options extends WorkerBackendBrowserOptions | WorkerBackendServerOptions =
    WorkerBackendServerOptions,
> = Partial<Options> & { enabled?: boolean };

/** Setting enabled to false overrides every kind and creates no worker threads. */
export interface WorkerPoolConfig<
  Options extends WorkerBackendBrowserOptions | WorkerBackendServerOptions =
    WorkerBackendServerOptions,
> {
  enabled: boolean;
  kinds: Readonly<Record<string, WorkerKindConfig<Options>>>;
}

interface WorkerTaskOptions {
  signal: AbortSignal;
  /** Wait before encoding when the pool is full; omitted calls reject at the admission limit. */
  whenFull?: 'wait' | 'reject';
}

/** The value a task definition sends to a worker, and what it holds until the task settles. */
export interface WorkerEncodedInput<WireInput> {
  value: WireInput;
  /** Buffers moved to the worker; each must be owned by this value. */
  transferList: readonly ArrayBuffer[];
  /**
   * Called exactly once after the task settles, with a result, an error, or a
   * cancellation, including when the pool fails or the manager closes. When
   * `release` runs, the worker has not started the task, has finished it, or
   * has stopped and its output is discarded: a native worker's thread has
   * exited, and a browser worker has been terminated but may still run
   * briefly. A task moved to another worker is released after it settles on
   * that worker. `null` means the value holds nothing to release.
   */
  release: (() => void) | null;
}

/** Encode only when crossing a thread boundary; transfer lists must own their buffers. */
export interface WorkerTaskDefinition<Input, Output, WireInput, WireOutput> {
  filename: URL;
  name: string;
  /** Pool failures normally fall back inline; reject tasks that must keep execution off the caller. */
  failureMode?: 'inline' | 'reject';
  inline(input: Input, options: WorkerTaskOptions): Output | Promise<Output>;
  encode(input: Input): WorkerEncodedInput<WireInput>;
  /**
   * Called synchronously with the worker that receives the task, each time
   * the pool starts it on a worker: the first time, and again when the pool
   * moves it to another worker. The pool calls it before it sends the task,
   * so the controls it posts on `worker` run before the task. It must not
   * call the pool. A throw rejects the task with that error and keeps the
   * worker. `null` means the task needs nothing of its worker; the inline
   * path never calls it.
   */
  dispatch: ((input: Input, worker: WorkerChannel) => void) | null;
  /**
   * Decodes the result for the task whose input is `input`. The pool calls
   * `decode` before it releases the task or disposes the sending worker's
   * resources. If the task is cancelled after `decode` returns, the caller
   * drops the decoded output.
   */
  decode(output: WireOutput, input: Input): Output;
  /**
   * Called exactly once for each worker result that is not decoded because
   * its task was cancelled after the worker finished it. `discard` frees what
   * the result holds outside the message, such as shared memory the worker
   * allocated. It must not throw.
   */
  discard(output: WireOutput): void;
}

export interface WorkerTask<Input, Output> {
  /** Pool availability: failed pools report `inline`, but definitions can reject instead. */
  readonly mode: 'inline' | 'worker';
  /** Whether the kind has reached its `max_threads + max_queue` task limit. */
  readonly full: boolean;
  run(input: Input, options: WorkerTaskOptions): Promise<Output>;
}

/** Task definitions are independent of the platform selected by the pool owner. */
export interface WorkerTaskRegistry {
  register<Input, Output, WireInput, WireOutput>(
    kind: string,
    definition: WorkerTaskDefinition<Input, Output, WireInput, WireOutput>,
  ): WorkerTask<Input, Output>;
}
