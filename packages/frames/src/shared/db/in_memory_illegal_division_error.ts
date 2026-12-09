/**
 * An integer remainder ClickHouse refuses as `ILLEGAL_DIVISION`: a zero
 * divisor, or the minimal signed number over `-1`, whose result does not fit
 * the type. The statement fails on both paths with the same message. A
 * floating division by zero yields `inf` or `nan` on both and raises nothing.
 */
export class InMemoryIllegalDivisionError extends Error {
  constructor(message: 'Division by zero' | 'Division of minimal signed number by minus one') {
    super(message);
    this.name = 'InMemoryIllegalDivisionError';
  }

  static is(error: unknown): error is InMemoryIllegalDivisionError {
    return error instanceof InMemoryIllegalDivisionError;
  }
}
