/** A timestamp shift exceeds the signed 64-bit millisecond representation. */
export class InMemoryTemporalOverflowError extends Error {
  constructor() {
    super('Decimal math overflow');
    this.name = 'InMemoryTemporalOverflowError';
  }
  static is(error: unknown): error is InMemoryTemporalOverflowError {
    return error instanceof InMemoryTemporalOverflowError;
  }
}
