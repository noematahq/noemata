/** A template reference or parameter set that a workflow or resource template cannot accept. */
export class TemplateParameterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TemplateParameterError';
  }

  static is(error: unknown): error is TemplateParameterError {
    return error instanceof TemplateParameterError;
  }
}
