export class SharedCredentialSetupError extends Error {
  constructor() {
    super(
      'Managed shared credentials require a shared deployment coordinator. Configure a remote deployment with shared coordination and initialize it, or unset encryption.credential_key.',
    );
    this.name = 'SharedCredentialSetupError';
  }
  static is(error: unknown): error is SharedCredentialSetupError {
    return error instanceof SharedCredentialSetupError;
  }
}
