/** A git command that a test ran exited with a non-zero code. */
export class GitCommandError extends Error {
  /** Git's exit code, or `null` when a signal ended the process. */
  readonly exitCode: number | null;

  constructor(args: readonly string[], exitCode: number | null, stderr: string) {
    super(`git ${args.join(' ')} exited with code ${exitCode}: ${stderr.trim()}`);
    this.name = 'GitCommandError';
    this.exitCode = exitCode;
  }

  static is(error: unknown): error is GitCommandError {
    return error instanceof GitCommandError;
  }
}
