/** A `TableBufferScope` was opened while another one was open in the same isolate. */
export class TableBufferScopeError extends Error {
  override readonly name = 'TableBufferScopeError';

  static is(error: unknown): error is TableBufferScopeError {
    return error instanceof TableBufferScopeError;
  }
}
