import type { RevalidationDependent } from '../entry_revalidation.ts';

/** A dependent that records the `finished` promise of each execution it is told about. */
export interface RecordingDependent extends RevalidationDependent {
  readonly executions: Promise<void>[];
}

export function recordingDependent(): RecordingDependent {
  const executions: Promise<void>[] = [];
  return {
    executions,
    revalidate(finished) {
      executions.push(finished);
    },
  };
}
