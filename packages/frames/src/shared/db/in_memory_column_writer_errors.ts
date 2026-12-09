/** A column writer received a cell count that differs from its configured row count. */
export class InMemoryColumnWriterError extends Error {
  override readonly name = 'InMemoryColumnWriterError';

  static is(error: unknown): error is InMemoryColumnWriterError {
    return error instanceof InMemoryColumnWriterError;
  }
}
