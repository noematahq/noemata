/** A handler's wire value and the buffers it transfers to the caller. */
export interface WorkerResult<T> {
  value: T;
  transferList: ArrayBuffer[];
}
