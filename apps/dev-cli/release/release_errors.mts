/** A release step that cannot continue. The message tells the operator what to do. */
export class ReleaseError extends Error {
  static is(error: unknown): error is ReleaseError {
    return error instanceof ReleaseError;
  }

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ReleaseError';
  }
}
