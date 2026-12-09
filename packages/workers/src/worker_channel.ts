/**
 * The channel for one live worker. The pool passes it to a task's `dispatch`
 * and owns it for the worker's lifetime.
 */
export interface WorkerChannel {
  /**
   * Aborted when the pool stops the worker or the worker exits, including at
   * the close of the pool. The reason is the cause of the stop.
   */
  readonly signal: AbortSignal;
  /**
   * Posts `value` to the worker entry's control `name`. The worker runs the
   * control before each task the pool starts there after this call. Controls
   * bypass admission and do not keep the worker alive or change its idle
   * timeout. The call does nothing after `signal` aborts. A control that
   * throws stops the worker. The task whose dispatch posted the control
   * rejects with the control error. Other tasks not yet started there move to
   * another worker, except browser tasks whose transferred buffers have moved
   * to the stopped worker; those tasks reject. Throws when `value` cannot be
   * cloned.
   */
  post(name: string, value: unknown, transferList: readonly ArrayBuffer[]): void;
}
