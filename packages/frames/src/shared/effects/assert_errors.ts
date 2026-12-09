/** An assertion's SQL returned a non-empty error message. */
export class AssertionFailedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AssertionFailedError';
  }
  static is(error: unknown): error is AssertionFailedError {
    return error instanceof AssertionFailedError;
  }
}

/** Assertion SQL must return a nullable string for every input row. */
export class AssertionResultError extends Error {
  constructor() {
    super('@expr/assert: error must evaluate to a string or NULL.');
    this.name = 'AssertionResultError';
  }
  static is(error: unknown): error is AssertionResultError {
    return error instanceof AssertionResultError;
  }
}
