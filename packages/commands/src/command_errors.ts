/**
 * A command stopped at a prompt because its non-interactive answer is an abort. The message tells the caller how to
 * proceed, such as which flag to pass.
 */
export class CommandAbortedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CommandAbortedError';
  }

  static is(error: unknown): error is CommandAbortedError {
    return error instanceof CommandAbortedError;
  }
}

/**
 * A request names no registered command, or its arguments do not match the
 * options schema of the command.
 */
export class CommandRequestError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'CommandRequestError';
  }

  static is(error: unknown): error is CommandRequestError {
    return error instanceof CommandRequestError;
  }
}

/** A registry already holds a command with this name. */
export class CommandAlreadyRegisteredError extends Error {
  constructor(name: string) {
    super(`A command named "${name}" is already registered`);
    this.name = 'CommandAlreadyRegisteredError';
  }

  static is(error: unknown): error is CommandAlreadyRegisteredError {
    return error instanceof CommandAlreadyRegisteredError;
  }
}

/** A command name is not a `snake_case` word or a path of `snake_case` words. */
export class InvalidCommandNameError extends Error {
  constructor(name: string | readonly string[]) {
    super(
      `${JSON.stringify(name)} is not a command name. A name is a snake_case word or a path of snake_case words`,
    );
    this.name = 'InvalidCommandNameError';
  }

  static is(error: unknown): error is InvalidCommandNameError {
    return error instanceof InvalidCommandNameError;
  }
}
