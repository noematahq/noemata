/** Read-only commands require CLI initialization to have persisted an identity. */
export class MissingInstanceIdentityError extends Error {
  constructor(path: string, options: ErrorOptions) {
    super(
      `Missing instance identity at ${path}. Run noemata config for this project before publishing or fetching.`,
      options,
    );
    this.name = 'MissingInstanceIdentityError';
  }

  static is(error: unknown): error is MissingInstanceIdentityError {
    return error instanceof MissingInstanceIdentityError;
  }
}
