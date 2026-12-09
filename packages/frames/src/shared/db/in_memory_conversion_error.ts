/**
 * A number the executor refuses to convert to an Int64. ClickHouse raises
 * `CANNOT_CONVERT_TYPE` for NaN or an infinity, and the statement fails on
 * both paths with the same message. For a float at or above 2^63 ClickHouse
 * returns a value that depends on the server's CPU: INT64_MIN on x86-64 and
 * INT64_MAX on arm64.
 */
export class InMemoryConversionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InMemoryConversionError';
  }

  static is(error: unknown): error is InMemoryConversionError {
    return error instanceof InMemoryConversionError;
  }
}
