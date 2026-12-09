/** A Pi model, configuration, or turn failure. */
export class PiError extends Error {
  override readonly name = 'PiError';
  static is(error: unknown): error is PiError {
    return error instanceof PiError;
  }
}
