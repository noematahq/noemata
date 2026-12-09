/** The `type` of a {@link ThreadStatsSample} message a worker posts to the main thread. */
export const THREAD_STATS_MESSAGE = 'noemata.thread.stats';

/** One worker thread's cumulative CPU time and current memory, as it reports them. */
export interface ThreadStatsSample {
  type: typeof THREAD_STATS_MESSAGE;
  threadId: number;
  /** The pool kind the thread serves, from the `workerData` the backend passes. */
  kind: string;
  /** Cumulative microseconds since the thread started, from `process.threadCpuUsage()`. */
  cpu: { user: number; system: number };
  /** Bytes, from `v8.getHeapStatistics()` in the thread's own isolate. */
  heap: { used: number; limit: number };
  /** Bytes outside the V8 heap, read in the thread itself. */
  memory: ThreadMemory;
}

/** Memory one thread holds outside its V8 heap, in bytes. */
export interface ThreadMemory {
  /**
   * Live `ArrayBuffer` and `SharedArrayBuffer` bytes allocated by this thread,
   * from `process.memoryUsage().arrayBuffers`. A buffer counts only on the
   * thread that allocated it, so the sum over threads counts each buffer once.
   */
  arrayBuffers: number;
  /**
   * External memory V8 accounts to this isolate, from
   * `v8.getHeapStatistics().external_memory`. It includes `ArrayBuffer` bytes
   * but excludes `SharedArrayBuffer` bytes.
   */
  external: number;
}

export function isThreadStatsSample(message: unknown): message is ThreadStatsSample {
  return (
    typeof message === 'object' &&
    message !== null &&
    (message as { type?: unknown }).type === THREAD_STATS_MESSAGE
  );
}
