/** A raw read of a rollup asked for a column that the rollup does not store. */
export class UnknownRollupColumnError extends Error {
  readonly column: string;

  constructor(column: string) {
    super(`The rollup stores no column ${column}.`);
    this.name = 'UnknownRollupColumnError';
    this.column = column;
  }

  static is(error: unknown): error is UnknownRollupColumnError {
    return error instanceof this;
  }
}
