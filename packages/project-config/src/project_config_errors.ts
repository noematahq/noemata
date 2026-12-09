/** A `noemata.json` the CLI cannot act on as written; the message says what to change. */
export class InvalidProjectConfigError extends Error {
  readonly file: string;

  constructor(file: string, reason: string, options?: ErrorOptions) {
    super(`${file}: ${reason}`, options);
    this.name = 'InvalidProjectConfigError';
    this.file = file;
  }

  static is(error: unknown): error is InvalidProjectConfigError {
    return error instanceof InvalidProjectConfigError;
  }
}

/**
 * Invalid `noemata.local.json` content, including agents that become invalid
 * when combined with `noemata.json`.
 */
export class InvalidProjectLocalConfigError extends Error {
  readonly file: string;

  constructor(file: string, reason: string, options?: ErrorOptions) {
    super(`${file}: ${reason}`, options);
    this.name = 'InvalidProjectLocalConfigError';
    this.file = file;
  }

  static is(error: unknown): error is InvalidProjectLocalConfigError {
    return error instanceof InvalidProjectLocalConfigError;
  }
}
