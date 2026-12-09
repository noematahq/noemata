/** A value key that is not a relative path inside the coordination directory. */
export class InvalidCoordinatorValueKeyError extends Error {
  constructor(key: string) {
    super(
      `Coordinator value key "${key}" must stay inside the coordination directory and outside its reserved .locks directory`,
    );
    this.name = 'InvalidCoordinatorValueKeyError';
  }

  static is(error: unknown): error is InvalidCoordinatorValueKeyError {
    return error instanceof InvalidCoordinatorValueKeyError;
  }
}
