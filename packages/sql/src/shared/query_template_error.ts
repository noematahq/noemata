/** An invalid declaration, composition, or binding in a query template. */
export class QueryTemplateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QueryTemplateError';
  }

  static is(error: unknown): error is QueryTemplateError {
    return error instanceof QueryTemplateError;
  }
}
