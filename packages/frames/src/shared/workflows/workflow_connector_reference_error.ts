/** A workflow calls a connector that is missing, invalid, disabled, or outside its scope. */
export class WorkflowConnectorReferenceError extends Error {
  constructor(workflow: string, ref: string, cause: unknown) {
    super(
      `Workflow "${workflow}" cannot resolve connector "${ref}": ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
    this.name = 'WorkflowConnectorReferenceError';
  }

  static is(error: unknown): error is WorkflowConnectorReferenceError {
    return error instanceof WorkflowConnectorReferenceError;
  }
}
