/** Authored execution options apply to a statement and cannot be scoped to a tagged subquery. */
export class SubquerySettingsError extends Error {
  constructor() {
    super('Query execution options must be declared at the statement root');
    this.name = 'SubquerySettingsError';
  }

  static is(error: unknown): error is SubquerySettingsError {
    return error instanceof SubquerySettingsError;
  }
}
