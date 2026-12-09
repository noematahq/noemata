import type { MessagePort } from 'node:worker_threads';
import type { ThreadStatsSample } from './thread_stats_protocol.ts';

/**
 * Request record, written by the main thread for each task and each control
 * after it posts the payload on the request port. Little-endian `u32` task ID
 * at byte 0; `i32` task state at byte 4, read and written only with `Atomics`;
 * `u32` request kind at byte 8. Bytes 12–31 are reserved for arena references.
 */
export const REQUEST_RECORD_BYTES = 32;
export const REQUEST_ID = 0;
const REQUEST_STATE = 4;
export const REQUEST_KIND = 8;

/** The record is a task, which the worker claims before it runs it. */
export const REQUEST_TASK = 0;
/**
 * The record is a control of the slot's `WorkerChannel`. The main thread never
 * claims it; the worker runs it and completes it as {@link STATUS_SKIPPED}.
 * Its task ID is the task whose dispatch posted it, or `0`.
 */
export const REQUEST_CONTROL = 1;

/** Index in `SharedRecordRing.words` of the state field at byte offset `at`. */
export function requestState(at: number): number {
  return (at + REQUEST_STATE) / 4;
}

/** The task is queued and has not been claimed. */
export const TASK_QUEUED = 0;
/** The worker claimed the task and may run it. */
export const TASK_STARTED = 1;
/** The main thread claimed the task first; the worker skips it. */
export const TASK_CANCELLED = 2;

/**
 * Completion record, published by the worker after it posts the task's result
 * or error on the result port. Little-endian `u32` task ID at byte 0, `u32`
 * status at byte 4, `f64` start time (`epochNow()`) at byte 8, and `f64` run
 * time in milliseconds at byte 16. Bytes 24–47 are reserved for arena
 * references.
 */
export const COMPLETION_RECORD_BYTES = 48;
export const COMPLETION_ID = 0;
export const COMPLETION_STATUS = 4;
export const COMPLETION_STARTED_AT = 8;
export const COMPLETION_RUN_MS = 16;

/** The result port holds the handler's value. */
export const STATUS_RESULT = 0;
/** The result port holds a handler error or result-cloning error. */
export const STATUS_ERROR = 1;
/**
 * The task was cancelled before it started, or the record was a control that
 * ran; the result port holds nothing for it.
 */
export const STATUS_SKIPPED = 2;
/**
 * The record was a control that threw; the result port holds the error. The
 * worker runs no later request.
 */
export const STATUS_CONTROL_ERROR = 3;

/** The `workerData` `nativeWorkerBackend` passes to each thread. */
export interface NativeWorkerData {
  /** The pool kind, which names the thread's runtime samples. */
  kind: string;
  requests: SharedArrayBuffer;
  completions: SharedArrayBuffer;
  /** Receives one {@link NativeWorkerPayload} for each request record, task or control. */
  payloads: MessagePort;
  /** Carries the result or error of each completion record that is not skipped, control errors included. */
  results: MessagePort;
  /** The thread's `WorkerResources.data`, or `null` when the pool kind has no resource provider. */
  resources: unknown;
}

export interface NativeWorkerPayload {
  name: string;
  value: unknown;
}

/** Messages a thread posts on `parentPort`. */
export type NativeWorkerMessage = { ready: true } | ThreadStatsSample;
