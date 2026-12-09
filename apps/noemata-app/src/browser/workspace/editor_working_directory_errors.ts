/** The editors use reads, writes, and deletes; the other working-directory operations have no caller in the browser. */
export class UnsupportedEditorOperationError extends Error {
  readonly operation: string;
  constructor(operation: string) {
    super(
      `The editor working directory does not support the "${operation}" operation in a bulk call.`,
    );
    this.name = 'UnsupportedEditorOperationError';
    this.operation = operation;
  }
  static is(error: unknown): error is UnsupportedEditorOperationError {
    return error instanceof UnsupportedEditorOperationError;
  }
}
