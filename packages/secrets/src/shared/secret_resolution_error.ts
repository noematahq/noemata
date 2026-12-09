const messages = {
  unsupported_source:
    'This host has no resolver for the declared secret source. Configure the matching host capability.',
  forbidden_env:
    'The secret environment variable name must start with NOEMATA_SECRET_ and contain only uppercase letters, digits, and underscores after the prefix.',
  missing_env:
    'The secret environment variable is missing or empty. Set it in the executing host environment and restart the host.',
};

/** Credential resolution failed without including credential material in the error. */
export class SecretResolutionError extends Error {
  readonly reason: keyof typeof messages;

  constructor(reason: SecretResolutionError['reason']) {
    super(`Secret resolution failed: ${messages[reason]}`);
    this.name = 'SecretResolutionError';
    this.reason = reason;
  }

  static is(value: unknown): value is SecretResolutionError {
    return value instanceof SecretResolutionError;
  }
}
