/** Error raised when `from` text is neither a table name nor a table function call. */
export class TableExpressionTextError extends Error {
  readonly text: string;

  constructor(text: string) {
    super(
      `\`${text}\` in \`from\` is not a table name or a table function call. ` +
        'Write a subquery as a tagged query level, such as `{ "query": … }`.',
    );
    this.name = 'TableExpressionTextError';
    this.text = text;
  }

  static is(error: unknown): error is TableExpressionTextError {
    return error instanceof TableExpressionTextError;
  }
}
