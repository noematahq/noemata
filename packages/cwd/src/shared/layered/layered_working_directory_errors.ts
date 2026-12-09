/** A mutation of a path that no layer of the working directory accepts. */
export class UnwritablePathError extends Error {
  readonly path: string;
  constructor(path: string) {
    super(`No layer of this working directory accepts writes to "${path}".`);
    this.name = 'UnwritablePathError';
    this.path = path;
  }
  static is(error: unknown): error is UnwritablePathError {
    return error instanceof UnwritablePathError;
  }
}
