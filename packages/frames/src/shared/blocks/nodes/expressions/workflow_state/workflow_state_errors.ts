/** A `@expr/workflow_state` read of a key with no stored value and no `defaults`. */
export class WorkflowStateKeyError extends Error {
  readonly key: string;

  constructor(key: string) {
    super(
      `Workflow state key "${key}" has no stored value and no defaults. ` +
        `Add "defaults" to the read (a table default is spelled @expr/empty_table, so joins see its columns).`,
    );
    this.name = 'WorkflowStateKeyError';
    this.key = key;
  }

  static is(error: unknown): error is WorkflowStateKeyError {
    return error instanceof WorkflowStateKeyError;
  }
}

/**
 * A `@expr/set_workflow_state` invoked anywhere but a top-level workflow
 * step. Only a top-level step checkpoints, and a write must be part of a
 * checkpoint to be replayed on resume and exported at run end.
 */
export class WorkflowStateWriteOutsideStepError extends Error {
  constructor(key: string) {
    super(
      `A workflow state write ("${key}") must be a top-level workflow step; ` +
        `nested inside another expression it cannot checkpoint.`,
    );
    this.name = 'WorkflowStateWriteOutsideStepError';
  }

  static is(error: unknown): error is WorkflowStateWriteOutsideStepError {
    return error instanceof WorkflowStateWriteOutsideStepError;
  }
}
