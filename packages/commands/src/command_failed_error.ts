/**
 * An expected execution failure whose message a host can display to the
 * caller. `statusCode` is the HTTP status that a server answers the failure
 * with, such as 409 for a conflict. It defaults to 400.
 */
export class CommandFailedError extends Error {
  readonly statusCode: number;
  /**
   * The command option whose value caused the failure, as a dotted path such
   * as `name` or `params.owner`. `null` when the failure concerns no single option.
   */
  readonly option: string | null;

  constructor(
    message: string,
    options?: ErrorOptions & { statusCode?: number; option?: string | null },
  ) {
    super(message, options);
    this.name = 'CommandFailedError';
    this.statusCode = options?.statusCode ?? 400;
    this.option = options?.option ?? null;
  }

  static is(error: unknown): error is CommandFailedError {
    return error instanceof CommandFailedError;
  }
}
