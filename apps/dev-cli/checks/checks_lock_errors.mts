/** A check run gave up waiting for the checks lock that another run holds. */
export class ChecksLockTimeoutError extends Error {
  override readonly name = 'ChecksLockTimeoutError';

  static is(error: unknown): error is ChecksLockTimeoutError {
    return error instanceof ChecksLockTimeoutError;
  }
}
