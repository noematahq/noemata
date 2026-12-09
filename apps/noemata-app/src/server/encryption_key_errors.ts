/**
 * Raised by `assertUsableEncryptionKey` when a production server would boot on
 * the placeholder DEK from `defaultAppConfigBase`.
 */
export class PlaceholderEncryptionKeyError extends Error {
  constructor() {
    super(
      'encryption.server_key is still the placeholder value, which is published in the Noemata source. ' +
        'Session cookies are encrypted with it and carry database credentials, so anyone could ' +
        'read and forge them. Set NOEMATA_ENCRYPTION_SERVER_KEY to 64 hex characters ' +
        '(`openssl rand -hex 32`), or run `noemata init`, which generates one into the project .env.',
    );
    this.name = 'PlaceholderEncryptionKeyError';
  }

  static is(error: unknown): error is PlaceholderEncryptionKeyError {
    return error instanceof PlaceholderEncryptionKeyError;
  }
}
