import { createContextKey } from '../../blocks/runtime/context/context_key.ts';

/**
 * One staged run-state write: `set` stores the value under the key, and
 * `remove` deletes the key from the run's exported state. A key a step
 * does not stage keeps its value from the previous run.
 */
export type StagedStateWrite = { set: unknown } | { remove: {} };

/**
 * The enclosing step's staging buffer, seeded per step by `@expr/step`
 * beside the trigger context. `@expr/set_step_state` merges writes into it
 * while the step's value is being computed; when the step checkpoints, a
 * non-empty buffer turns the checkpoint into the dual `{ entries, value }`
 * form. Last write per key wins, and a memoized step never seeds the buffer —
 * the stored checkpoint already carries the entries.
 */
export interface StepStagingValue {
  stage(writes: Record<string, StagedStateWrite>): void;
}

export const StepStagingContext = createContextKey<StepStagingValue>('StepStaging');
