import { logs, SeverityNumber, type LogRecord } from '@opentelemetry/api-logs';
import { formatDurationAuto } from '@noemata/format/format_utils.ts';
import { recordEventId } from '@noemata/frames/shared/workflows/records/record_ids.ts';
import type { RunOutcome } from '@noemata/frames-schema/workflows/records/record_names.ts';
import {
  RUN_ATTRIBUTES,
  RUN_EVENT_NAME,
  RUNTIME_ATTRIBUTES,
  SCOPE_ATTRIBUTES,
  WORKFLOW_SCOPE_NAME,
} from '@noemata/frames-schema/workflows/records/record_names.ts';
import type { ViewInstanceNode } from '@noemata/frames/shared/view/model/view_instance_node.ts';
import type { WorkflowRunOutcome, WorkflowRunTrigger } from '../executor/workflow_run_outcome.ts';

/** One finished run, as the executor reports it. */
export interface WorkflowRunFinished {
  runId: string;
  workflowRef: string;
  workflowHash: string;
  trigger: WorkflowRunTrigger;
  /** The view instance of the run's host; an instance without a host route for a run without a host frame. */
  view: ViewInstanceNode;
  /** Epoch milliseconds this execution slice was admitted, before storage preparation. */
  startedAt: number;
  finishedAt: number;
  /** Completed steps, including the prefix retained at an initialization yield. */
  steps: number;
  /** Rows evaluated by a completed declarative detection; `null` for pipelines and incomplete detections. */
  evaluatedRows: number | null;
  status: WorkflowRunOutcome;
}

const SEVERITY: Record<RunOutcome, { number: SeverityNumber; text: string }> = {
  completed: { number: SeverityNumber.INFO, text: 'INFO' },
  yielded: { number: SeverityNumber.INFO, text: 'INFO' },
  aborted: { number: SeverityNumber.WARN, text: 'WARN' },
  failed: { number: SeverityNumber.ERROR, text: 'ERROR' },
};

export function runOutcome(status: WorkflowRunOutcome): RunOutcome {
  if ('completed' in status) {
    return 'completed';
  }
  if ('yielded' in status) {
    return 'yielded';
  }
  return 'failed' in status ? 'failed' : 'aborted';
}

/** Key of the trigger variant, currently `schedule`. */
export function triggerKind(trigger: WorkflowRunTrigger): string {
  const [kind] = Object.keys(trigger);
  return kind ?? '';
}

/**
 * Returns `noemata.workflow.frame_id` and `noemata.workflow.route` for the run's view.
 * Returns an empty object when the view has no host route.
 */
export function workflowFrameAttributes(view: ViewInstanceNode): Record<string, string> {
  const { route } = view;
  return route === null
    ? {}
    : {
        [RUNTIME_ATTRIBUTES.workflowFrameId]: route.fileFrame.frameId,
        [RUNTIME_ATTRIBUTES.workflowRoute]: route.fileFrame.routeId,
      };
}

/** Creates the `noemata.workflow.run` log record from a finished run. */
export function workflowRunRecord(run: WorkflowRunFinished): LogRecord {
  const outcome = runOutcome(run.status);
  const durationMs = run.finishedAt - run.startedAt;
  return {
    timestamp: run.finishedAt,
    severityNumber: SEVERITY[outcome].number,
    severityText: SEVERITY[outcome].text,
    eventName: RUN_EVENT_NAME,
    body: runBody(run.workflowRef, run.status, durationMs, run.steps),
    attributes: {
      [SCOPE_ATTRIBUTES.workflowRef]: run.workflowRef,
      [SCOPE_ATTRIBUTES.workflowHash]: run.workflowHash,
      [RUNTIME_ATTRIBUTES.runId]: run.runId,
      [RUNTIME_ATTRIBUTES.occurrence]: run.trigger.schedule.occurrence,
      [RUNTIME_ATTRIBUTES.eventId]: recordEventId({
        ref: run.workflowRef,
        runId: run.runId,
        outcome,
        ...('yielded' in run.status && { started_at: run.startedAt }),
      }),
      ...workflowFrameAttributes(run.view),
      [RUN_ATTRIBUTES.outcome]: outcome,
      [RUN_ATTRIBUTES.trigger]: triggerKind(run.trigger),
      [RUN_ATTRIBUTES.phaseMs]: run.trigger.schedule.phaseMs,
      [RUN_ATTRIBUTES.durationMs]: durationMs,
      ...(run.evaluatedRows !== null && {
        [RUN_ATTRIBUTES.evaluatedRows]: run.evaluatedRows,
      }),
      [RUN_ATTRIBUTES.steps]: run.steps,
      ...('failed' in run.status && {
        [RUN_ATTRIBUTES.failedStep]: run.status.failed.stepIndex,
        [RUN_ATTRIBUTES.error]: run.status.failed.message,
      }),
    },
  };
}

/**
 * Emit the run record through the Logs API under the `noemata.workflows`
 * scope. Called while the run's `workflow.run` span is active, so the SDK
 * attaches its trace context.
 */
export function emitWorkflowRunRecord(run: WorkflowRunFinished): void {
  logs.getLogger(WORKFLOW_SCOPE_NAME).emit(workflowRunRecord(run));
}

function runBody(
  ref: string,
  status: WorkflowRunOutcome,
  durationMs: number,
  steps: number,
): string {
  const elapsed = formatDurationAuto(durationMs);
  if ('yielded' in status) {
    return `Workflow ${ref} yielded after ${elapsed}`;
  }
  if ('completed' in status) {
    return `Workflow ${ref} completed ${steps} step${steps === 1 ? '' : 's'} in ${elapsed}`;
  }
  if ('failed' in status) {
    return `Workflow ${ref} failed at step ${status.failed.stepIndex} after ${elapsed}: ${status.failed.message}`;
  }
  return `Workflow ${ref} was aborted after ${elapsed}`;
}
