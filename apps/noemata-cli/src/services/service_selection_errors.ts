/**
 * A `--only` / `--except` value named one or more services that don't exist.
 * Carries the unknown tokens and the valid names so the CLI can print an
 * actionable error.
 */
export class InvalidServiceSelectionError extends Error {
  readonly invalid: string[];
  readonly valid: readonly string[];

  constructor(invalid: string[], valid: readonly string[]) {
    super(
      `Unknown service${invalid.length > 1 ? 's' : ''}: ${invalid.join(', ')}. ` +
        `Valid services: ${valid.join(', ')}.`,
    );
    this.name = 'InvalidServiceSelectionError';
    this.invalid = invalid;
    this.valid = valid;
  }

  static is(error: unknown): error is InvalidServiceSelectionError {
    return error instanceof InvalidServiceSelectionError;
  }
}
