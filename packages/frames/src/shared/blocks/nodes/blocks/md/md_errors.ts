/** A `@block/md` `file` that cannot be read as Markdown text. */
export class MarkdownFileError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(`@block/md: ${message}`, options);
    this.name = 'MarkdownFileError';
  }

  static is(error: unknown): error is MarkdownFileError {
    return error instanceof this;
  }
}
