/** An executable plan could not be stored or read from its binary representation. */
export class InMemoryPlanStorageError extends Error {
  override readonly name = 'InMemoryPlanStorageError';

  static is(error: unknown): error is InMemoryPlanStorageError {
    return error instanceof InMemoryPlanStorageError;
  }
}
