import {
  ATTR_NOEMATA_WORKFLOW_FRAME_ID,
  ATTR_NOEMATA_WORKFLOW_ROUTE,
} from '@noemata/telemetry/semconv';

/** Workflow telemetry names and reserved authored-attribute patterns. */

/**
 * Instrumentation scope of every record this framework produces. The views
 * select their stream by `EventName`; this scope distinguishes the
 * framework's records from bring-your-own producers emitting the same event
 * names through the collector.
 */
export const WORKFLOW_SCOPE_NAME = 'noemata.workflows';

/**
 * Scope attributes: the workflow reference, its title, the executable definition
 * fingerprint, and the seconds between the scheduled occurrence and the previous one.
 */
export const SCOPE_ATTRIBUTES = {
  workflowRef: 'noemata.workflow.ref',
  workflowTitle: 'noemata.workflow.title',
  workflowStep: 'noemata.workflow.step',
  workflowHash: 'noemata.workflow.hash',
  workflowIntervalSeconds: 'noemata.workflow.interval_seconds',
} as const;

/** Names of runtime-added attributes on workflow records. */
export const RUNTIME_ATTRIBUTES = {
  runId: 'noemata.workflow.run_id',
  occurrence: 'noemata.workflow.occurrence',
  eventId: 'noemata.event.id',
  workflowFrameId: ATTR_NOEMATA_WORKFLOW_FRAME_ID,
  workflowRoute: ATTR_NOEMATA_WORKFLOW_ROUTE,
} as const;

/** Default event name for standalone emits without a detector. */
export const EXTRACT_EVENT_NAME = 'noemata.extract';

/**
 * Names an authored record attribute may not use: `event.name` and the
 * `noemata.*` namespace, which the runtime stamps with the record's own
 * identity and correlation attributes.
 */
export const RECORD_ATTRIBUTE_NAME_PATTERN = /^(?!noemata\.|event\.name$).+$/;

/** Resource attributes that do not impersonate the emitting telemetry SDK. */
export const RESOURCE_ATTRIBUTE_NAME_PATTERN = /^(?!telemetry\.sdk\.).+$/;

/**
 * One record per finished run, whatever it executed; the `workflow_runs`
 * view's stream. Emitted by the executor, so it exists for every run,
 * including runs that emitted nothing themselves.
 */
export const RUN_EVENT_NAME = 'noemata.workflow.run';

/** The `run.*` attributes of a {@link RUN_EVENT_NAME} record. */
export const RUN_ATTRIBUTES = {
  outcome: 'run.outcome',
  trigger: 'run.trigger',
  phaseMs: 'run.phase_ms',
  durationMs: 'run.duration_ms',
  evaluatedRows: 'run.evaluated_rows',
  steps: 'run.steps',
  failedStep: 'run.failed_step',
  error: 'run.error',
} as const;

export type RunOutcome = 'completed' | 'failed' | 'aborted' | 'yielded';
