export type WorkflowRunTrigger = {
  schedule: {
    occurrence: string;
    /** Milliseconds the schedule's phase deferred the run past `occurrence`. */
    phaseMs: number;
  };
};
export type WorkflowRunOutcome =
  | { completed: {} }
  | { failed: { stepIndex: number; message: string } }
  | { aborted: {} }
  | { yielded: {} };
