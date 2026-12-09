/** Secret references cannot be converted into ordinary expression data. */
export class SecretHandleError extends Error {
  constructor() {
    super('Secret references cannot be serialized or converted to plaintext.');
    this.name = 'SecretHandleError';
  }

  static is(error: unknown): error is SecretHandleError {
    return error instanceof SecretHandleError;
  }
}
