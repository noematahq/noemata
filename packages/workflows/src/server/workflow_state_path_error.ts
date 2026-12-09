/** A workflow reference cannot identify a safe, unambiguous state directory. */
export class WorkflowStatePathError extends Error {
  constructor(ref: string) {
    super(`Invalid workflow state reference: ${ref}`);
    this.name = 'WorkflowStatePathError';
  }

  static is(error: unknown): error is WorkflowStatePathError {
    return error instanceof WorkflowStatePathError;
  }
}
