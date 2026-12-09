/**
 * Thrown when `@expr/resolve` walks a structure deeper than the
 * configured maximum. Acts as a guard against accidental cycles or
 * runaway nesting in user-authored configs.
 */
export class ResolveDepthExceededError extends Error {
  readonly path: string;
  readonly limit: number;

  constructor(path: string, limit: number) {
    super(`@expr/resolve traversal exceeded maximum depth ${limit} at ${path || '<root>'}`);
    this.name = 'ResolveDepthExceededError';
    this.path = path;
    this.limit = limit;
  }

  static is(value: unknown): value is ResolveDepthExceededError {
    return value instanceof ResolveDepthExceededError;
  }
}
