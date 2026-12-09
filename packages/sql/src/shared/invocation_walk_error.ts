/**
 * Thrown when a walk asks an invocation for its children without a template
 * environment. A walk reads an invocation through `NodeRead` or
 * `NodeContext`, which resolve its slots through its arguments.
 */
export class InvocationWalkError extends Error {
  constructor(method: string) {
    super(
      `QueryInvocationNode.${method} has no environment to read the prepared body in; read the invocation through NodeRead or NodeContext.`,
    );
    this.name = 'InvocationWalkError';
  }

  static is(error: unknown): error is InvocationWalkError {
    return error instanceof InvocationWalkError;
  }
}
