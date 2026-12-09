/** A schema contains incompatible required fields or object boundaries. */
export class UnsatisfiableSchemaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsatisfiableSchemaError';
  }

  static is(value: unknown): value is UnsatisfiableSchemaError {
    return value instanceof UnsatisfiableSchemaError;
  }
}
