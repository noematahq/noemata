/**
 * A lookup, `equals`, `in`, or `null` reads a value other than a scalar, a
 * `Row` with one cell, or a `Table` with one column and at most one row, or
 * `empty` reads an object other than an array, a `Row`, or a `Table`.
 */
export class ExprCaseValueError extends Error {
  constructor(detail: string) {
    super(`@expr/case: ${detail}`);
    this.name = 'ExprCaseValueError';
  }

  static is(error: unknown): error is ExprCaseValueError {
    return error instanceof ExprCaseValueError;
  }
}

/** A `when` branch and its case both omit `from`. */
export class ExprCaseBranchFromError extends Error {
  /** The position of the branch in `branches`. */
  readonly index: number;

  constructor(index: number) {
    super(
      `@expr/case: branch ${index} has no \`from\`; set \`from\` on the branch or on the \`when\` case.`,
    );
    this.name = 'ExprCaseBranchFromError';
    this.index = index;
  }

  static is(error: unknown): error is ExprCaseBranchFromError {
    return error instanceof ExprCaseBranchFromError;
  }
}
