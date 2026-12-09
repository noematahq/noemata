export type DBAuthValidationErrorCode =
  'invalid_credentials' | 'unauthorized' | 'forbidden' | 'db_unavailable' | 'unknown';

export interface DBAuthValidationErrorOptions {
  code: DBAuthValidationErrorCode;
}

export class DBAuthValidationError extends Error {
  readonly code: DBAuthValidationErrorCode;

  constructor(options: DBAuthValidationErrorOptions, errOptions?: ErrorOptions) {
    super('Failed to validate credentials', errOptions);
    this.name = 'DBAuthValidationError';
    this.code = options.code;
  }

  static is(error: unknown): error is DBAuthValidationError {
    return error instanceof DBAuthValidationError;
  }
}
