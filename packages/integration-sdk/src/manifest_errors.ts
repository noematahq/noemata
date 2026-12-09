/** A `package.json` whose `noemata` field does not describe a valid integration. */
export class InvalidIntegrationManifestError extends Error {
  readonly packageName: string;

  constructor(packageName: string, reason: string) {
    super(`${packageName}: invalid integration manifest: ${reason}`);
    this.name = 'InvalidIntegrationManifestError';
    this.packageName = packageName;
  }

  static is(error: unknown): error is InvalidIntegrationManifestError {
    return error instanceof InvalidIntegrationManifestError;
  }
}
