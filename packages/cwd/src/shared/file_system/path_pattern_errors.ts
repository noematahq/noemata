/**
 * Thrown when a path pattern uses glob syntax outside the supported subset
 * (see {@link compilePathPattern}). Restricting patterns to the subset is what
 * lets every matcher — in-memory and ClickHouse SQL — share one exact
 * definition, so this is a user-actionable authoring error rather than an
 * internal fault.
 */
export class PathPatternError extends Error {
  readonly pattern: string;

  constructor(pattern: string, reason: string) {
    super(`Unsupported path pattern "${pattern}": ${reason}`);
    this.name = 'PathPatternError';
    this.pattern = pattern;
  }

  static is(value: unknown): value is PathPatternError {
    return value instanceof PathPatternError;
  }
}
