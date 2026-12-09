/** Invalid generic arguments, body, or unbounded recursive specialization. */
export class GenericSchemaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GenericSchemaError';
  }

  static is(error: unknown): error is GenericSchemaError {
    return error instanceof GenericSchemaError;
  }
}
