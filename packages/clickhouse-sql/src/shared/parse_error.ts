/** Fields used to create a {@link SQLParseError} without retaining an error's stack. */
export interface SQLParseFailure {
  readonly reason: string;
  readonly source: string;
  readonly offset: number;
}

/**
 * A text's syntax tree, or the fields of its syntax error. An error's stack
 * trace retains the objects of the compilation that first read the text, so
 * the syntax keeps the fields and each read that throws builds a new error.
 */
export type SyntaxTree<Tree> = { tree: Tree } | { failure: SQLParseFailure };

/** Syntax error with the source offset where parsing stopped. */
export class SQLParseError extends Error implements SQLParseFailure {
  /** The message without the offset suffix. */
  readonly reason: string;
  readonly offset: number;
  readonly source: string;

  constructor(reason: string, source: string, offset: number) {
    super(`${reason} at offset ${offset}`);
    this.name = 'SQLParseError';
    this.reason = reason;
    this.offset = offset;
    this.source = source;
  }

  /** Creates an error from its cached fields. */
  static from(failure: SQLParseFailure): SQLParseError {
    return new SQLParseError(failure.reason, failure.source, failure.offset);
  }

  static is(error: unknown): error is SQLParseError {
    return error instanceof SQLParseError;
  }

  /** The line, column, and offending line text, for a rendered message. */
  position(): { line: number; column: number; lineText: string } {
    let line = 1;
    let lineStart = 0;
    for (let i = 0; i < this.offset && i < this.source.length; i++) {
      if (this.source.charCodeAt(i) === 10) {
        line++;
        lineStart = i + 1;
      }
    }
    let lineEnd = this.source.indexOf('\n', lineStart);
    if (lineEnd === -1) {
      lineEnd = this.source.length;
    }
    return {
      line,
      column: this.offset - lineStart + 1,
      lineText: this.source.slice(lineStart, lineEnd),
    };
  }
}
