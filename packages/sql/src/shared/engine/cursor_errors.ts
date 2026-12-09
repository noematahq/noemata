/** A part of a cursor lies outside the range of the bits the cursor has for it. */
export class CursorRangeError extends Error {
  override readonly name = 'CursorRangeError';

  constructor(part: string, value: number, limit: number) {
    super(`The ${part} ${value} of a statement cursor is outside the range 0 to ${limit}.`);
  }

  static is(error: unknown): error is CursorRangeError {
    return error instanceof CursorRangeError;
  }
}
