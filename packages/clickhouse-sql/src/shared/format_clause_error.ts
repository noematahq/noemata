/** Thrown when a statement ends with a `FORMAT` clause. */
export class FormatClauseError extends Error {
  readonly format: string;

  constructor(format: string) {
    super(
      `A query cannot end in \`FORMAT ${format}\`: Noemata chooses the wire format for every ` +
        `query it runs. Remove the FORMAT clause.`,
    );
    this.name = 'FormatClauseError';
    this.format = format;
  }

  static is(value: unknown): value is FormatClauseError {
    return value instanceof FormatClauseError;
  }
}
