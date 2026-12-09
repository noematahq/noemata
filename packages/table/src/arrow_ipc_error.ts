/** Arrow IPC encoding failed to produce an in-memory stream. */
export class ArrowIPCError extends Error {
  override readonly name = 'ArrowIPCError';

  static is(error: unknown): error is ArrowIPCError {
    return error instanceof ArrowIPCError;
  }
}
