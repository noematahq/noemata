/** A configured encryption key cannot be used without changing its value. */
export class EncryptionKeyError extends Error {
  constructor(key: string) {
    super(
      `${key} must be a nonzero 256-bit hexadecimal key (64 hexadecimal characters). Restore or correct the configured key; it has not been replaced.`,
    );
    this.name = 'EncryptionKeyError';
  }
  static is(error: unknown): error is EncryptionKeyError {
    return error instanceof EncryptionKeyError;
  }
}
