/**
 * A window or bucket width given for a group of plan demand levels that the
 * analysis cannot bind: a window whose end is not after its start, or a
 * bucket width that is not a positive whole number of milliseconds.
 */
export class PlanDemandWindowError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlanDemandWindowError';
  }

  static is(error: unknown): error is PlanDemandWindowError {
    return error instanceof PlanDemandWindowError;
  }
}
