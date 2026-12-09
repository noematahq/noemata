/** A burn-rate evaluation read invalid SLI counts and cannot update alert state. */
export class BurnRateEvaluationError extends Error {
  constructor() {
    super(
      'The burn-rate SLI returned invalid counts. Good and total must be finite and nonnegative, and good must not exceed total.',
    );
    this.name = 'BurnRateEvaluationError';
  }

  static is(error: unknown): error is BurnRateEvaluationError {
    return error instanceof BurnRateEvaluationError;
  }
}
