/** A NULL input to a cast whose dialect-selected policy requires a non-null value. */
export class InMemoryNullConversionError extends Error {
  constructor() {
    super('Cannot convert NULL value to non-Nullable type');
    this.name = 'InMemoryNullConversionError';
  }

  static is(error: unknown): error is InMemoryNullConversionError {
    return error instanceof InMemoryNullConversionError;
  }
}
