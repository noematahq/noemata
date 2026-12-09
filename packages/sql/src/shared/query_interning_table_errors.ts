/** A read of the AST writer of an interning table that its owner disposed. */
export class QueryInterningTableDisposedError extends Error {
  constructor() {
    super('The interning table was disposed, so its entries keep no AST fragment.');
    this.name = 'QueryInterningTableDisposedError';
  }

  static is(error: unknown): error is QueryInterningTableDisposedError {
    return error instanceof QueryInterningTableDisposedError;
  }
}
