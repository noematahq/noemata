/** Error thrown when a query node body contains a value without a structural key. */
export class QueryNodeKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QueryNodeKeyError';
  }

  static is(error: unknown): error is QueryNodeKeyError {
    return error instanceof QueryNodeKeyError;
  }
}
