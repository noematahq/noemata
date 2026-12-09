/** A view level written as SQL text that the dialect could not parse as a statement. */
export class ViewLevelParseError extends Error {
  readonly sql: string;

  constructor(sql: string) {
    super(
      'A view level written as SQL text must parse as a statement, so its tag can scope it. ' +
        `Could not parse: ${sql}`,
    );
    this.name = 'ViewLevelParseError';
    this.sql = sql;
  }

  static is(error: unknown): error is ViewLevelParseError {
    return error instanceof ViewLevelParseError;
  }
}
