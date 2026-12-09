import { abortError } from '@noemata/std/abort.ts';
import type { WorkflowRunProgressStore } from './run_context.ts';
import type { EncodedStepValue } from './step_value_codec.ts';

/** Internal control result raised only after a continuation checkpoint is durable. */
export class WorkflowYield extends Error {
  constructor() {
    // Ending a slice is cancellation for expression-level telemetry, not failure.
    super('Workflow yielded after checkpointing progress', { cause: abortError() });
    this.name = 'WorkflowYield';
  }

  static is(error: unknown): error is WorkflowYield {
    return error instanceof WorkflowYield;
  }
}

/** Persist detector-owned progress and stop this execution without completing its step. */
export async function yieldWorkflow(
  store: WorkflowRunProgressStore,
  progress: EncodedStepValue,
): Promise<never> {
  await store.persist(progress);
  throw new WorkflowYield();
}

/** Recognize a yield through the expression engine's error wrappers. */
export function isWorkflowYield(error: unknown): boolean {
  if (WorkflowYield.is(error)) {
    return true;
  }
  if (error instanceof AggregateError) {
    return error.errors.length > 0 && error.errors.every(isWorkflowYield);
  }
  return error instanceof Error && error.cause !== undefined && isWorkflowYield(error.cause);
}
