/** The workflow source is unavailable; the scheduler pauses until it can list workflows again. */
export class WorkflowSourceUnavailableError extends Error {
  constructor(message: string, options: { cause: unknown }) {
    super(message, options);
    this.name = 'WorkflowSourceUnavailableError';
  }
  static is(error: unknown): error is WorkflowSourceUnavailableError {
    return error instanceof WorkflowSourceUnavailableError;
  }
}
