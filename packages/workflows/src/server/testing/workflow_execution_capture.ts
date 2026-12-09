import type { WorkflowPipelineOutcome } from '@noemata/frames/shared/workflows/runtime/run_pipeline.ts';
import { exportedRunState } from '@noemata/frames/shared/workflows/runtime/run_pipeline.ts';
import type { EncodedStepValue } from '@noemata/frames/shared/workflows/runtime/step_value_codec.ts';
import type {
  WorkflowExecutionRequest,
  WorkflowExecutorPool,
} from '../executor/workflow_executor_pool.ts';
import type { WorkflowRunOutcome } from '../executor/workflow_run_outcome.ts';

interface CapturedRun extends Pick<
  WorkflowExecutionRequest,
  'runId' | 'workflowRef' | 'instance' | 'trigger' | 'window' | 'state'
> {
  status: WorkflowRunOutcome;
  steps: EncodedStepValue[];
}

/** Test observer for runtime outputs; it performs no persistence or recovery. */
export class WorkflowExecutionCapture implements WorkflowExecutorPool {
  private readonly pool: WorkflowExecutorPool;
  private readonly runs: Map<string, CapturedRun>;

  constructor(pool: WorkflowExecutorPool, runs = new Map<string, CapturedRun>()) {
    this.pool = pool;
    this.runs = runs;
  }
  dispose() {
    return this.pool.dispose();
  }

  async execute(request: WorkflowExecutionRequest): Promise<WorkflowPipelineOutcome> {
    const outcome = await this.pool.execute(request);
    if ('previewed' in outcome) {
      throw new Error('Scheduled execution cannot use preview services');
    }
    const { runId, workflowRef, instance, trigger, window, state } = request;
    const status: WorkflowRunOutcome =
      'completed' in outcome
        ? { completed: {} }
        : 'yielded' in outcome
          ? { yielded: {} }
          : 'aborted' in outcome
            ? { aborted: {} }
            : {
                failed: {
                  stepIndex: outcome.failed.stepIndex,
                  message: outcome.failed.error.message,
                },
              };
    const steps =
      'completed' in outcome
        ? outcome.completed.outputs
        : 'yielded' in outcome
          ? outcome.yielded.outputs
          : 'aborted' in outcome
            ? outcome.aborted.outputs
            : outcome.failed.outputs;
    this.runs.set(runId, { runId, workflowRef, instance, trigger, window, state, status, steps });
    return outcome;
  }

  async getRun(runId: string) {
    return this.runs.get(runId) ?? null;
  }
  async listRuns() {
    return { runs: [...this.runs.values()] };
  }
  async readRunState(runId: string) {
    const run = this.runs.get(runId);
    return run === undefined ? null : exportedRunState(run.state, run.steps);
  }
}
