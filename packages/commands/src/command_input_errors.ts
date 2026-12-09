/** An answer does not satisfy the prompt's constraints. */
export class CommandInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CommandInputError';
  }

  static is(error: unknown): error is CommandInputError {
    return error instanceof CommandInputError;
  }
}

/** The user cancelled an interactive prompt. */
export class CommandCancelledError extends Error {
  constructor() {
    super('Cancelled.');
    this.name = 'CommandCancelledError';
  }

  static is(error: unknown): error is CommandCancelledError {
    return error instanceof CommandCancelledError;
  }
}
