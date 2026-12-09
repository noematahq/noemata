/**
 * Raised when the scheduler is the only enabled component and cannot start
 * with the current configuration.
 */
export class SchedulerUnavailableError extends Error {
  constructor() {
    super(
      'The scheduler is the only enabled component and cannot start with this configuration. ' +
        'See the info-level "Workflow scheduling disabled" log for the reason.',
    );
    this.name = 'SchedulerUnavailableError';
  }

  static is(error: unknown): error is SchedulerUnavailableError {
    return error instanceof SchedulerUnavailableError;
  }
}
