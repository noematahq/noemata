/** Thrown when the credential stores cannot be read to check a declaration; the cause is withheld. */
export class CredentialCheckError extends Error {
  constructor(options?: ErrorOptions) {
    super(
      'The credential stores could not be checked. Check database access and the credential store configuration.',
      options,
    );
    this.name = 'CredentialCheckError';
  }

  static is(error: unknown): error is CredentialCheckError {
    return error instanceof CredentialCheckError;
  }
}
