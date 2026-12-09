/** The column the run history joins on: the row's `Ref` against the run view's `WorkflowRef`. */
export const WORKFLOW_REF_COLUMN = 'Ref';

/** The `workflow_runs` scalars joined onto each row, keyed by `WorkflowRef`. */
export const WORKFLOW_RUN_COLUMNS = [
  'WorkflowRef',
  'RunCount',
  'FailureCount',
  'LastRunAt',
  'LastOutcome',
  'LastError',
  'LastRunDurationMs',
  'LastPhaseMs',
  'RunDurationP95',
] as const;
