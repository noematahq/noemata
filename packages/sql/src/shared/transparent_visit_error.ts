/**
 * Thrown when a visit reaches a slot that no entered invocation declares and
 * its visitor has no `unbound` handler.
 */
export class TransparentVisitError extends Error {
  constructor() {
    super(
      'A slot that no entered invocation declares reached a visitor without an `unbound` handler; visit it in the context of an invocation that declares it.',
    );
    this.name = 'TransparentVisitError';
  }

  static is(error: unknown): error is TransparentVisitError {
    return error instanceof TransparentVisitError;
  }
}
