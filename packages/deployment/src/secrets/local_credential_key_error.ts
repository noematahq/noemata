/** Never replace a missing local key while encrypted records remain. */
export class LocalCredentialKeyError extends Error {
  constructor() {
    super(
      'The local credential key is missing but credential records exist. Restore the project key from backup; a new key cannot decrypt those records.',
    );
    this.name = 'LocalCredentialKeyError';
  }
  static is(error: unknown): error is LocalCredentialKeyError {
    return error instanceof LocalCredentialKeyError;
  }
}
