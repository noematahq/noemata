/**
 * The project's backend can't be used: none is configured, or the configured
 * one isn't reachable. Distinct from a frame problem — a command reports it as
 * infrastructure rather than blaming the frame it was about to render.
 */
export class ProjectDBUnavailableError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ProjectDBUnavailableError';
  }

  static is(error: unknown): error is ProjectDBUnavailableError {
    return error instanceof ProjectDBUnavailableError;
  }
}
