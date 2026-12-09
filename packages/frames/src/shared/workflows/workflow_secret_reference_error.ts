/** A workflow references a missing, invalid, or inaccessible secret declaration. */
export class WorkflowSecretReferenceError extends Error {
  constructor(workflow: string, path: string, cause: unknown) {
    super(
      `Workflow "${workflow}" cannot load secret declaration "${path}". Check that the file exists, has a valid secret definition, and is accessible from this workflow's scope.`,
      { cause },
    );
    this.name = 'WorkflowSecretReferenceError';
  }

  static is(error: unknown): error is WorkflowSecretReferenceError {
    return error instanceof WorkflowSecretReferenceError;
  }
}
