export class CodexError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'CodexError';
  }
  static is(error: unknown): error is CodexError {
    return error instanceof CodexError;
  }
}
