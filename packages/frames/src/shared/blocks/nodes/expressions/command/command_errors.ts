import type { CommandFailure } from '../../../../commands/command_runner.ts';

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
  /** The command option the failure concerns, or `null` when the command names none. */
  readonly option: string | null;

  constructor(failure: CommandFailure) {
    super(failure.message);
    this.name = 'CommandFailedError';
    this.option = failure.option ?? null;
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
