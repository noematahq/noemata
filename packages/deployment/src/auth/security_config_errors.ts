/** Raised at startup when the server config's authentication and database identity settings cannot be served. */
export class InvalidSecurityConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidSecurityConfigError';
  }

  static is(error: unknown): error is InvalidSecurityConfigError {
    return error instanceof InvalidSecurityConfigError;
  }
}
