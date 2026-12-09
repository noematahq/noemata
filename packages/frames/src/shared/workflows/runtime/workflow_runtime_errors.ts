/**
 * A workflow-tier expression (`@expr/step` today) compiled outside a run — no
 * executor seeded the run context. The workflow counterpart of the effects'
 * `EffectOutsideTriggerError`: effects need only a trigger context, but
 * expressions that touch cross-run machinery need the run itself.
 */
export class WorkflowExpressionOutsideRunError extends Error {
  constructor(expressionType: string) {
    super(
      `${expressionType} executes only inside a workflow run — the workflow executor seeds its run context`,
    );
    this.name = 'WorkflowExpressionOutsideRunError';
  }

  static is(error: unknown): error is WorkflowExpressionOutsideRunError {
    return error instanceof WorkflowExpressionOutsideRunError;
  }
}

/**
 * A resumed step found a checkpoint at its index that is not what the step
 * writes — a state-write node whose checkpoint lacks its key, or is not a
 * state-write envelope at all. The cached output and the supplied definition disagree
 * on the step layout, so the run can continue on neither.
 */
export class WorkflowCheckpointMismatchError extends Error {
  constructor(stepIndex: number, detail: string) {
    super(`Checkpoint ${stepIndex} does not match the step that produces it: ${detail}`);
    this.name = 'WorkflowCheckpointMismatchError';
  }

  static is(error: unknown): error is WorkflowCheckpointMismatchError {
    return error instanceof WorkflowCheckpointMismatchError;
  }
}

/**
 * Tags an error with the step it surfaced in, so the outcome names a step
 * rather than an engine node. The innermost tag wins — see
 * {@link tagWorkflowStepFailure}.
 */
export class WorkflowStepFailedError extends Error {
  readonly stepIndex: number;

  constructor(stepIndex: number, cause: unknown) {
    // The cause's message rides along so run telemetry carries
    // the actual failure, not just the step number.
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(`Workflow step ${stepIndex} failed: ${detail}`, { cause });
    this.name = 'WorkflowStepFailedError';
    this.stepIndex = stepIndex;
  }

  static is(error: unknown): error is WorkflowStepFailedError {
    return error instanceof WorkflowStepFailedError;
  }
}

/**
 * Tag `error` as step `stepIndex`'s failure — unless a nested step already
 * tagged it, in which case the deeper (more precise) tag stands and the error
 * passes through unchanged.
 */
export function tagWorkflowStepFailure(error: unknown, stepIndex: number): Error {
  if (findWorkflowStepFailure(error)) {
    return error as Error;
  }
  return new WorkflowStepFailedError(stepIndex, error);
}

/** The innermost step tag on `error`'s cause chain, or `null`. */
export function findWorkflowStepFailure(error: unknown): WorkflowStepFailedError | null {
  let current = error;
  for (let depth = 0; current !== undefined && current !== null && depth < 16; depth++) {
    if (WorkflowStepFailedError.is(current)) {
      return current;
    }
    current = (current as Error).cause;
  }
  return null;
}

/** A run that did not settle within its wall-clock budget. */
export class WorkflowRunTimeoutError extends Error {
  readonly timeoutMs: number;
  readonly pendingNodes: readonly string[];
  constructor(timeoutMs: number, pendingNodes: readonly string[]) {
    super(
      `Workflow run did not settle within ${timeoutMs}ms` +
        (pendingNodes.length > 0 ? ` (pending: ${pendingNodes.join(', ')})` : ''),
    );
    this.name = 'WorkflowRunTimeoutError';
    this.timeoutMs = timeoutMs;
    this.pendingNodes = pendingNodes;
  }

  static is(error: unknown): error is WorkflowRunTimeoutError {
    return error instanceof WorkflowRunTimeoutError;
  }
}

/** A workflow pipeline tried to embed a frame — workflows resolve no frames. */
export class WorkflowFrameResolutionError extends Error {
  constructor(workflowRef: string, routeId: string) {
    super(
      `Workflow ${workflowRef} tried to resolve frame "${routeId}" — workflows embed no frames`,
    );
    this.name = 'WorkflowFrameResolutionError';
  }

  static is(error: unknown): error is WorkflowFrameResolutionError {
    return error instanceof WorkflowFrameResolutionError;
  }
}
