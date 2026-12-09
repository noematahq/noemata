/** A node host, or a node that a node host owns, was used after its disposal. */
export class NodeHostDisposedError extends Error {
  /** `subject` names the disposed host or node, such as `WorkflowRuntimeHost`. */
  constructor(subject: string) {
    super(`${subject} was used after its disposal.`);
    this.name = 'NodeHostDisposedError';
  }

  static is(error: unknown): error is NodeHostDisposedError {
    return error instanceof NodeHostDisposedError;
  }
}
