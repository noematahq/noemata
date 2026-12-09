/**
 * Thrown when a {@link TimeBound} string is neither valid date math nor a
 * parseable timestamp. A user-actionable validation failure (the author wrote a
 * malformed `from`/`to`), so it is a distinct class the UI/CLI can single out.
 */
export class InvalidTimeBoundError extends Error {
  readonly value: string;

  constructor(value: string) {
    super(`Invalid time bound: "${value}"`);
    this.name = 'InvalidTimeBoundError';
    this.value = value;
  }

  static is(error: unknown): error is InvalidTimeBoundError {
    return error instanceof InvalidTimeBoundError;
  }
}

/**
 * Thrown when a timezone other than `'UTC'` is requested. Bucket alignment and
 * display accept a `Timezone` but implement only UTC.
 */
export class UnsupportedTimezoneError extends Error {
  readonly timezone: string;

  constructor(timezone: string) {
    super(`Timezone '${timezone}' is not supported (only 'UTC' is supported today)`);
    this.name = 'UnsupportedTimezoneError';
    this.timezone = timezone;
  }

  static is(error: unknown): error is UnsupportedTimezoneError {
    return error instanceof UnsupportedTimezoneError;
  }
}
