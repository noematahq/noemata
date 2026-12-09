export class WorkflowAdmissionConflictError extends Error {
  constructor(ref: string) {
    super(`Workflow occurrence was already attempted or superseded: ${ref}`);
    this.name = 'WorkflowAdmissionConflictError';
  }

  static is(error: unknown): error is WorkflowAdmissionConflictError {
    return error instanceof WorkflowAdmissionConflictError;
  }
}

export class InvalidWorkflowStateError extends Error {
  constructor(path: string, cause: unknown) {
    super(`Invalid workflow state: ${path}`, { cause });
    this.name = 'InvalidWorkflowStateError';
  }

  static is(error: unknown): error is InvalidWorkflowStateError {
    return error instanceof InvalidWorkflowStateError;
  }
}
