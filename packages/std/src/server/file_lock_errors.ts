/** Thrown when another process holds a file's lock for longer than the wait allows. */
export class FileLockTimeoutError extends Error {
  /** The file whose lock was held. */
  readonly path: string;

  constructor(path: string) {
    super(`Another process is updating ${path}. Try again.`);
    this.name = 'FileLockTimeoutError';
    this.path = path;
  }

  static is(error: unknown): error is FileLockTimeoutError {
    return error instanceof FileLockTimeoutError;
  }
}
