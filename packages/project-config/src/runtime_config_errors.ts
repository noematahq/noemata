/** Authored settings or host inputs cannot resolve to a usable runtime configuration. */
export class RuntimeConfigError extends Error {
  readonly path: string;

  constructor(path: string, message: string, options?: ErrorOptions) {
    super(`${path}: ${message}`, options);
    this.name = 'RuntimeConfigError';
    this.path = path;
  }

  static is(error: unknown): error is RuntimeConfigError {
    return error instanceof RuntimeConfigError;
  }
}
