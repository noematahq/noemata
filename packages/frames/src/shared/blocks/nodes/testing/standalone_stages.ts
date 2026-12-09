import {
  untrackedExecutions,
  type ExecutionTracker,
} from '../../runtime/expressions/execution_tracker.ts';
import { Stages } from '../../runtime/expressions/stages.ts';
import { UpdateBatch } from '../../runtime/expressions/update_batch.ts';

/** Stages outside an ownership tree, with a batch of their own. */
export function standaloneStages(executions: ExecutionTracker = untrackedExecutions): Stages {
  return new Stages({ executions, batch: new UpdateBatch(), owner: null });
}
