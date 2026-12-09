/** The frame resolver does not provide a command runner for `@expr/command`. */
export class CommandRunnerUnavailableError extends Error {
  constructor(command: string) {
    super(`@expr/command cannot run "${command}": this host runs no commands`);
    this.name = 'CommandRunnerUnavailableError';
  }

  static is(error: unknown): error is CommandRunnerUnavailableError {
    return error instanceof this;
  }
}

/** The command reported a failed outcome. */
export class CommandFailedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CommandFailedError';
  }

  static is(error: unknown): error is CommandFailedError {
    return error instanceof this;
  }
}

/** The `progress` option of `@expr/command` does not resolve to a writable binding. */
export class CommandProgressBindingError extends Error {
  constructor(command: string) {
    super(
      `@expr/command "${command}": progress must be a writable binding, such as @expr/context_state`,
    );
    this.name = 'CommandProgressBindingError';
  }

  static is(error: unknown): error is CommandProgressBindingError {
    return error instanceof this;
  }
}
