/**
 * Thrown when a plan executes while a placeholder that reads its value from
 * the context of the statement (a `lookup` hole) has no value.
 */
export class UnboundPlaceholderError extends Error {
  override readonly name = 'UnboundPlaceholderError';
  /** The name of the placeholder as the statement is authored. */
  readonly placeholder: string;

  constructor(placeholder: string) {
    super(`The placeholder {${placeholder}} has no value.`);
    this.placeholder = placeholder;
  }

  static is(error: unknown): error is UnboundPlaceholderError {
    return error instanceof UnboundPlaceholderError;
  }
}
