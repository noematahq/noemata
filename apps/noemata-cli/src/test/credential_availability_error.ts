/** A referenced credential is unavailable to the validating host. */
export class CredentialAvailabilityError extends Error {
  constructor(path: string, reason: string, options?: ErrorOptions) {
    super(`Secret "${path}": ${reason}.`, options);
    this.name = 'CredentialAvailabilityError';
  }

  static is(error: unknown): error is CredentialAvailabilityError {
    return error instanceof CredentialAvailabilityError;
  }
}
