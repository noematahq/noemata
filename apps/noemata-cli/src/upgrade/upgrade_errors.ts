/** An upgrade needs a file conflict or unsupported conversion resolved before retrying. */
export class UpgradeError extends Error {
  override readonly name = 'UpgradeError';
  static is(error: unknown): error is UpgradeError {
    return error instanceof UpgradeError;
  }
}
