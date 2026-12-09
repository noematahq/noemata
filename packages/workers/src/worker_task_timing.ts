/**
 * Task start time and handler duration measured on the worker thread.
 * `startedAt` uses `performance.timeOrigin + performance.now()` so main-thread
 * timestamps use the same clock.
 */
export interface WorkerTaskTiming {
  startedAt: number;
  runMs: number;
}

/** A task result with its start time and run duration. */
export interface TimedWorkerOutput {
  value: unknown;
  timing: WorkerTaskTiming;
}

/** Milliseconds on a clock the main thread and every worker thread share. */
export function epochNow(): number {
  return performance.timeOrigin + performance.now();
}
