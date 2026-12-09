/**
 * Development mode was requested where it cannot run — the CLI is the published
 * bundle, or no monorepo root sits above it.
 *
 * Deliberately not a `ServiceUnsupportedError`: that means "skip this service",
 * which for `up --dev` would start the rest of the stack without the UI and
 * exit 0.
 */
export class DevLaunchUnavailableError extends Error {
  static is(error: unknown): error is DevLaunchUnavailableError {
    return error instanceof DevLaunchUnavailableError;
  }

  constructor(message: string) {
    super(message);
    this.name = 'DevLaunchUnavailableError';
  }
}
