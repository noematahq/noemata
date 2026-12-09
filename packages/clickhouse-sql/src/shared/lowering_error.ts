/** A query node that has no meaning in the position it was found, or that ClickHouse cannot express. */
export class LoweringError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LoweringError';
  }

  static is(error: unknown): error is LoweringError {
    return error instanceof LoweringError;
  }
}
