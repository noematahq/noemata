/** Thrown when a `WITH RECURSIVE` clause contains a `MATERIALIZED` CTE. */
export class MaterializedRecursiveCTEError extends Error {
  readonly cte: string;

  constructor(cte: string) {
    super(
      `ClickHouse rejects \`${cte} AS MATERIALIZED\` inside \`WITH RECURSIVE\`. Declare ` +
        `\`${cte}\` in an outer \`WITH\` and put the recursive query in a subquery.`,
    );
    this.name = 'MaterializedRecursiveCTEError';
    this.cte = cte;
  }

  static is(value: unknown): value is MaterializedRecursiveCTEError {
    return value instanceof MaterializedRecursiveCTEError;
  }
}
