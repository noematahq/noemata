/** Thrown when a plan binds a value that has no text for the plan key, such as a function. */
export class PlanValueError extends Error {
  override readonly name = 'PlanValueError';

  constructor(type: string) {
    super(`A plan cannot bind a value of type ${type}`);
  }

  static is(error: unknown): error is PlanValueError {
    return error instanceof PlanValueError;
  }
}
