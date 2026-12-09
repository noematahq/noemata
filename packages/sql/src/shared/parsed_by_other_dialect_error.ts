/**
 * Thrown when a dialect parses a text leaf that another dialect has already
 * read, whether or not that dialect could read the text. A parse only adds a
 * parse to a leaf, so a leaf keeps the parse of one dialect.
 */
export class ParsedByOtherDialectError extends Error {
  constructor(text: string, reader: string, dialect: string) {
    super(`The ${dialect} dialect cannot parse text that the ${reader} dialect has read: ${text}`);
    this.name = 'ParsedByOtherDialectError';
  }

  static is(error: unknown): error is ParsedByOtherDialectError {
    return error instanceof ParsedByOtherDialectError;
  }
}
