/** A template reference or parameter set that a workflow or resource template cannot accept. */
export class TemplateParameterError extends Error {
  /** The parameter the error concerns, or `null` when it concerns several or none. */
  readonly parameter: string | null;

  constructor(message: string, options?: { parameter?: string }) {
    super(message);
    this.name = 'TemplateParameterError';
    this.parameter = options?.parameter ?? null;
  }

  static is(error: unknown): error is TemplateParameterError {
    return error instanceof TemplateParameterError;
  }
}
