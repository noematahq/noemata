/** A path-filter binding namespace that cannot form a SQL parameter name. */
export class InvalidPathFilterParameterPrefixError extends Error {
  constructor(prefix: string) {
    super(`Invalid path-filter parameter prefix: ${JSON.stringify(prefix)}`);
    this.name = 'InvalidPathFilterParameterPrefixError';
  }

  static is(value: unknown): value is InvalidPathFilterParameterPrefixError {
    return value instanceof InvalidPathFilterParameterPrefixError;
  }
}
