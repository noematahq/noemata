/**
 * An expected execution failure whose message a host can display to the
 * caller. `statusCode` is the HTTP status that a server answers the failure
 * with, such as 409 for a conflict. It defaults to 400.
 */
export class CommandFailedError extends Error {
  readonly statusCode: number;

  constructor(message: string, options?: ErrorOptions & { statusCode?: number }) {
    super(message, options);
    this.name = 'CommandFailedError';
    this.statusCode = options?.statusCode ?? 400;
  }

  static is(error: unknown): error is CommandFailedError {
    return error instanceof CommandFailedError;
  }
}
