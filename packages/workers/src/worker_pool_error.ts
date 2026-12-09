/** An invalid pool definition, rejected admission, or closed manager. */
export class WorkerPoolError extends Error {
  override readonly name: string = 'WorkerPoolError';

  static is(error: unknown): error is WorkerPoolError {
    return error instanceof WorkerPoolError;
  }
}

/** A pool configuration that no pool can run with; the message names the config field. */
export class WorkerPoolConfigError extends WorkerPoolError {
  override readonly name: string = 'WorkerPoolConfigError';

  static override is(error: unknown): error is WorkerPoolConfigError {
    return error instanceof WorkerPoolConfigError;
  }
}
