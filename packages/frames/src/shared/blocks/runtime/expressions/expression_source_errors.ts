/** A one-shot evaluation whose source completed before it emitted a value. */
export class CompletedWithoutValueError extends Error {
  constructor() {
    super('The expression completed without a value');
    this.name = 'CompletedWithoutValueError';
  }

  static is(error: unknown): error is CompletedWithoutValueError {
    return error instanceof CompletedWithoutValueError;
  }
}
