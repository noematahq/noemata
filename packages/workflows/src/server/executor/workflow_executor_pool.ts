import type { WorkflowRunWindow } from '@noemata/frames/shared/workflows/runtime/run_window.ts';
import type { WorkflowInstanceNode } from '@noemata/frames/shared/workflows/workflow_instance_node.ts';
import type {
  WorkflowPipelineOutcome,
  WorkflowStepResult,
} from '@noemata/frames/shared/workflows/runtime/run_pipeline.ts';
import type { EncodedStepValue } from '@noemata/frames/shared/workflows/runtime/step_value_codec.ts';
import type { WorkflowRunTrigger } from './workflow_run_outcome.ts';

/**
 * Input for one workflow run. The instance is an object of this process: a
 * pool runs it on the caller's thread and does not serialize the request.
 */
export interface WorkflowExecutionRequest {
  runId: string;
  /** `<workspace path>#<name>` identifies state, idempotency keys, and errors. */
  workflowRef: string;
  /** The workflow on its host, with the template documents and the view instance a run reads. */
  instance: WorkflowInstanceNode;
  /** What started the run. */
  trigger: WorkflowRunTrigger;
  /** The evaluation window the run's timerange seeds from, or `null` for none. */
  window: WorkflowRunWindow | null;
  /**
   * The run's seeded cross-run state (the previous run's exported
   * `@expr/workflow_state` map), encoded and pinned with the run.
   */
  state: { entries: Record<string, EncodedStepValue> } | null;
  /** Outputs from deliberately completed initialization batches. */
  completed: readonly EncodedStepValue[];
  /** Latest in-memory progress at the current step. */
  progress: EncodedStepValue | null;
  /** The run's lifetime: shutdown, lease loss, or a per-run timeout. */
  signal: AbortSignal;
  /** Step-result callback, awaited before evaluating the next step. */
  onStepCompleted(step: WorkflowStepResult): Promise<void>;
  /** Reports durable progress within a step. */
  onProgress(progress: EncodedStepValue): Promise<void>;
}

/**
 * Default value for `workflows.max_concurrent_runs`. The dispatcher admits
 * this many runs per instance, and the pool enforces the same limit.
 */
export const DEFAULT_MAX_CONCURRENT_RUNS = 32;

/**
 * Executes workflow runs. The in-process implementation runs pipelines on the
 * caller's thread. Callers publish state and coordinate runs; the pool
 * evaluates each run.
 */
export interface WorkflowExecutorPool {
  execute(request: WorkflowExecutionRequest): Promise<WorkflowPipelineOutcome>;
  dispose(): Promise<void>;
}
