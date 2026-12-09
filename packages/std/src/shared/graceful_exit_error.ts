/**
 * Signals that the process should exit with a specific code without the
 * `run` harness treating it as an unexpected failure (no fatal log). Thrown
 * by commands that have already reported their own user-facing message and
 * just need to set the exit code.
 */
export class GracefulExitError {
  public readonly exitCode: number;
  constructor(exitCode: number = 1) {
    this.exitCode = exitCode;
  }

  static is(error: unknown) {
    return error instanceof GracefulExitError;
  }
}
