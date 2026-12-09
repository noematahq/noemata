/** A runtime parameter whose type does not match its planned operation. */
export class InMemoryParameterTypeError extends TypeError {
  constructor(index: number, expectedType: string) {
    super(`The plan requires parameter ${index} to be a ${expectedType}.`);
    this.name = 'InMemoryParameterTypeError';
  }

  static is(error: unknown): error is InMemoryParameterTypeError {
    return error instanceof InMemoryParameterTypeError;
  }
}
