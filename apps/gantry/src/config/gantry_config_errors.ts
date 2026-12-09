/** One schema-validation issue, structurally matching cfworker's `OutputUnit`. */
export interface GantryConfigIssue {
  instanceLocation: string;
  error: string;
}

/** Raised when the gantry config file can't be found at the resolved path. */
export class GantryConfigNotFoundError extends Error {
  readonly code = 'gantry_config_not_found';

  constructor(options: { path: string; cause?: unknown }) {
    super(
      `No gantry config found at ${options.path}. Create a gantry.json (or pass --config <path>).`,
      { cause: options.cause },
    );
    this.name = 'GantryConfigNotFoundError';
  }

  static is(err: unknown): err is GantryConfigNotFoundError {
    return err instanceof GantryConfigNotFoundError;
  }
}

/** Raised when the gantry config file does not satisfy {@link gantryConfigSchema}. */
export class GantryConfigInvalidError extends Error {
  readonly code = 'gantry_config_invalid';
  readonly issues: GantryConfigIssue[];

  constructor(options: { path: string; issues: GantryConfigIssue[]; cause?: unknown }) {
    const detail = options.issues
      .map((issue) => `\t- ${issue.instanceLocation || '(root)'}: ${issue.error}`)
      .join('\n');
    super(`Invalid gantry config at ${options.path}:\n${detail}`, { cause: options.cause });
    this.name = 'GantryConfigInvalidError';
    this.issues = options.issues;
  }

  static is(err: unknown): err is GantryConfigInvalidError {
    return err instanceof GantryConfigInvalidError;
  }
}
