/** A configured retention that is not a positive whole number of days. */
export class InvalidFileStoreRetentionError extends Error {
  constructor(subject: string, value: unknown) {
    super(`${subject} must be a positive whole number of days, got ${JSON.stringify(value)}`);
    this.name = 'InvalidFileStoreRetentionError';
  }

  static is(error: unknown): error is InvalidFileStoreRetentionError {
    return error instanceof InvalidFileStoreRetentionError;
  }
}
