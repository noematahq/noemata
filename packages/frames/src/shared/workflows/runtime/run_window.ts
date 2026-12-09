/** The query bounds and scheduling interval pinned when a run starts. */
export interface WorkflowRunWindow {
  from: string;
  to: string;
  /** Milliseconds since the preceding scheduled occurrence, independent of query lookback. */
  interval_ms: number;
}
