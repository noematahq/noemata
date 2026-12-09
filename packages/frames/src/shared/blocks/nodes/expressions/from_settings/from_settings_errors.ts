/**
 * The context has no deployment settings, or the revision has no settings
 * file for `@expr/from_settings` to read.
 */
export class ExprFromSettingsUnavailableError extends Error {
  constructor(detail: string) {
    super(`@expr/from_settings: ${detail}`);
    this.name = 'ExprFromSettingsUnavailableError';
  }

  static is(error: unknown): error is ExprFromSettingsUnavailableError {
    return error instanceof ExprFromSettingsUnavailableError;
  }
}
