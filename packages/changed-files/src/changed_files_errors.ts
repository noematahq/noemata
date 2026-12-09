/** Git could not list the changed files. */
export class ChangedFilesError extends Error {
  constructor(command: readonly string[], options: { cause: unknown }) {
    super(`git ${command.join(' ')} failed`, options);
    this.name = 'ChangedFilesError';
  }

  static is(error: unknown): error is ChangedFilesError {
    return error instanceof ChangedFilesError;
  }
}
