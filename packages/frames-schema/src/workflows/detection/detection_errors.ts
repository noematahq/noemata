/**
 * A detection cannot run as configured: the host has no collector to deliver
 * its records to, the run has no occurrence window to evaluate, or a value in
 * the definition is unusable in a way the schema cannot see. Thrown before
 * evaluation and before any state mutation, so a failed run leaves nothing
 * behind; the step tagging on the run outcome names the failing step.
 */
export class DetectionConfigError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'DetectionConfigError';
  }

  static is(error: unknown): error is DetectionConfigError {
    return error instanceof DetectionConfigError;
  }
}
