/** Safe diagnostic for credential commands; never retains credential input or parser causes. */
export class SecretCommandError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SecretCommandError';
  }
  static is(error: unknown): error is SecretCommandError {
    return error instanceof SecretCommandError;
  }
}
