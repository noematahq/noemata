import { defer } from '@noemata/std/defer.ts';
import type { BlockRuntimeZone } from '../zone/zone.ts';

/** Records the executions in flight for the host of an expression tree. */
export interface ExecutionTracker {
  /**
   * Marks one execution in flight and returns the function that ends it.
   * `blocking` has the meaning of `ZoneTaskOptions.blocking`.
   */
  begin(options: { blocking: boolean }): () => void;
}

/** Tracks each execution as a task of `zone`. */
export function zoneExecutionTracker(zone: BlockRuntimeZone): ExecutionTracker {
  return {
    begin(options) {
      const task = defer<void>();
      void zone.run(() => task.asPromise(), options);
      return task.resolve;
    },
  };
}

function endNothing(): void {}

/** An {@link ExecutionTracker} for hosts that do not track executions. */
export const untrackedExecutions: ExecutionTracker = {
  begin: () => endNothing,
};
