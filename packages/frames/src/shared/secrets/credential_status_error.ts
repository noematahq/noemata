/** Reports that credential status could not be read without exposing storage details. */
export class CredentialStatusError extends Error {
  constructor() {
    super('The credential status could not be read.');
    this.name = 'CredentialStatusError';
  }

  static is(error: unknown): error is CredentialStatusError {
    return error instanceof CredentialStatusError;
  }
}
