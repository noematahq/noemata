export class TableFactoryExpressionInputError extends Error {
  constructor(expression: string, message: string, options?: ErrorOptions) {
    super(`${expression}: ${message}`, options);
    this.name = 'TableFactoryExpressionInputError';
  }

  static is(error: unknown): error is TableFactoryExpressionInputError {
    return error instanceof this;
  }
}

export class TableFactoryExpressionFileError extends Error {
  constructor(expression: string, message: string, options?: ErrorOptions) {
    super(`${expression}: ${message}`, options);
    this.name = 'TableFactoryExpressionFileError';
  }

  static is(error: unknown): error is TableFactoryExpressionFileError {
    return error instanceof this;
  }
}
