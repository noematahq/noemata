/** Thrown when a dialect cannot parse SQL text. */
export class QueryParseError extends Error {
  /** The text the dialect could not parse. */
  readonly sql: string;

  constructor(message: string, sql: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'QueryParseError';
    this.sql = sql;
  }

  static is(error: unknown): error is QueryParseError {
    return error instanceof QueryParseError;
  }
}
