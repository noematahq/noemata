import type { SpanContext } from '@opentelemetry/api';
import type { WorkflowInstanceNode } from '@noemata/frames/shared/workflows/workflow_instance_node.ts';
import type { WorkflowRunWindow } from '@noemata/frames/shared/workflows/runtime/run_window.ts';
import { workflowDefinitionHash } from '@noemata/frames/shared/workflows/workflow_definition_hash.ts';
import {
  exportedRunState,
  type WorkflowPipelineOutcome,
} from '@noemata/frames/shared/workflows/runtime/run_pipeline.ts';
import {
  decodeStepValue,
  type EncodedStepValue,
} from '@noemata/frames/shared/workflows/runtime/step_value_codec.ts';
import { Table } from '@noemata/table/table.ts';
import {
  RUN_ATTRIBUTES,
  RUNTIME_ATTRIBUTES,
  SCOPE_ATTRIBUTES,
  WORKFLOW_SCOPE_NAME,
} from '@noemata/frames-schema/workflows/records/record_names.ts';
import { SpanStatusCode, withActiveSpan } from '@noemata/telemetry';
import {
  ATTR_NOEMATA_WORKFLOW_ADMISSION_WAIT,
  ATTR_NOEMATA_WORKFLOW_RESUMED,
} from '@noemata/telemetry/semconv';
import { ensureError } from '@noemata/std/error.ts';
import { schedulerMetrics } from '../scheduler/scheduler_telemetry.ts';
import {
  emitWorkflowRunRecord,
  workflowFrameAttributes,
  runOutcome,
  triggerKind,
} from '../telemetry/workflow_run_record.ts';
import type {
  WorkflowCommit,
  WorkflowPosition,
  WorkflowSavedState,
} from '../store/workflow_store.ts';
import type { WorkflowRunOutcome } from './workflow_run_outcome.ts';
import type { WorkflowExecutorPool } from './workflow_executor_pool.ts';

export interface ExecuteAdmittedWorkflowOptions {
  admittedAt: number;
  runId: string;
  /** The schedule phase the run was deferred by. */
  phaseMs: number;
  position: WorkflowPosition;
  saved: WorkflowSavedState;
  /** The workflow on its host. */
  instance: WorkflowInstanceNode;
  window: WorkflowRunWindow | null;
  pool: WorkflowExecutorPool;
  /**
   * The span that launched a scheduled run. The run is then the root of its own trace with a
   * link to that span. `null` for a run that belongs to its caller's trace, such as a test run,
   * which is a child of the active span.
   */
  launchedBy: SpanContext | null;
  signal: AbortSignal;
  commit(write: WorkflowCommit): Promise<WorkflowPosition>;
}

/** Execute one consumed occurrence; only successful state and deliberate yields are durable. */
export async function executeAdmittedWorkflow(
  options: ExecuteAdmittedWorkflowOptions,
): Promise<WorkflowRunOutcome> {
  const { position, signal } = options;
  const { instance } = options;
  const { source } = instance.workflow;
  const definitionHash = workflowDefinitionHash(instance);
  const continuation =
    options.saved.continuation?.definitionHash === definitionHash
      ? options.saved.continuation
      : null;
  const window =
    continuation?.window ??
    (options.window !== null && options.saved.catchUpFrom !== null
      ? {
          ...options.window,
          from:
            options.saved.catchUpFrom < options.window.from
              ? options.saved.catchUpFrom
              : options.window.from,
        }
      : options.window);
  const startedAt = Date.now() - (performance.now() - options.admittedAt);
  const trigger = {
    schedule: { occurrence: position.lastAttempted!, phaseMs: options.phaseMs },
  };
  const runStartedAt = performance.now();
  const admissionWaitS = (runStartedAt - options.admittedAt) / 1000;
  let runOutcomeLabel = 'ok';
  return withActiveSpan(
    'workflow.run',
    {
      scope: WORKFLOW_SCOPE_NAME,
      ...(options.launchedBy !== null && {
        root: true,
        links: [{ context: options.launchedBy }],
      }),
      attributes: {
        [RUNTIME_ATTRIBUTES.runId]: options.runId,
        [SCOPE_ATTRIBUTES.workflowRef]: position.workflowRef,
        [RUN_ATTRIBUTES.trigger]: triggerKind(trigger),
        [RUNTIME_ATTRIBUTES.occurrence]: trigger.schedule.occurrence,
        [RUN_ATTRIBUTES.phaseMs]: trigger.schedule.phaseMs,
        [ATTR_NOEMATA_WORKFLOW_ADMISSION_WAIT]: admissionWaitS,
        [ATTR_NOEMATA_WORKFLOW_RESUMED]: options.saved.continuation !== null,
        ...workflowFrameAttributes(instance.view),
      },
    },
    async (span) => {
      let steps = continuation?.completed.length ?? 0;
      let progress: EncodedStepValue | null = null;
      let status: WorkflowRunOutcome;
      let workflowHash = definitionHash;
      let evaluatedRows: number | null = null;
      try {
        const outcome = await options.pool.execute({
          runId: options.runId,
          workflowRef: position.workflowRef,
          instance,
          trigger,
          window,
          state: options.saved.state,
          completed: continuation?.completed ?? [],
          progress: continuation?.progress ?? null,
          signal,
          onStepCompleted: async ({ index }) => {
            steps = index + 1;
            progress = null;
          },
          onProgress: async (value) => {
            progress = value;
          },
        });
        workflowHash = outcome.workflowHash;
        status = outcomeStatus(outcome);
        if ('completed' in outcome || 'yielded' in outcome) {
          signal.throwIfAborted();
          if ('yielded' in outcome && progress === null) {
            throw new Error('Workflow yielded without initialization progress');
          }
          if (source.stateful || 'yielded' in outcome || continuation !== null) {
            await options.commit({
              position,
              signal,
              catchUpFrom:
                'completed' in outcome && continuation !== null ? (window?.to ?? null) : null,
              state:
                'completed' in outcome
                  ? exportedRunState(options.saved.state, outcome.completed.outputs)
                  : options.saved.state,
              continuation:
                'yielded' in outcome && progress !== null
                  ? { definitionHash, window, completed: outcome.yielded.outputs, progress }
                  : null,
            });
          }
        }
        if ('completed' in outcome && 'detect' in source.execute) {
          const tables = outcome.completed.outputs.map(decodeStepValue);
          if (tables.length > 0 && tables.every((value) => value instanceof Table)) {
            evaluatedRows = tables.reduce((sum, table) => sum + table.numRows, 0);
          }
        }
      } catch (error) {
        status = signal.aborted
          ? { aborted: {} }
          : { failed: { stepIndex: steps, message: ensureError(error).message } };
      }
      runOutcomeLabel = runOutcome(status);
      span.setAttributes({
        [SCOPE_ATTRIBUTES.workflowHash]: workflowHash,
        [RUN_ATTRIBUTES.outcome]: runOutcomeLabel,
        [RUN_ATTRIBUTES.steps]: steps,
      });
      if ('failed' in status) {
        span.setStatus({ code: SpanStatusCode.ERROR, message: status.failed.message });
      }
      schedulerMetrics.runDuration.record((performance.now() - runStartedAt) / 1000, {
        'noemata.workflow.run.outcome': runOutcomeLabel,
      });
      emitWorkflowRunRecord({
        runId: options.runId,
        workflowRef: position.workflowRef,
        workflowHash,
        trigger,
        view: instance.view,
        startedAt,
        finishedAt: Date.now(),
        steps,
        evaluatedRows,
        status,
      });
      return status;
    },
  );
}

function outcomeStatus(outcome: WorkflowPipelineOutcome): WorkflowRunOutcome {
  if ('previewed' in outcome) {
    throw new Error('Preview effect services cannot execute a scheduled workflow');
  }
  if ('completed' in outcome) {
    return { completed: {} };
  }
  if ('yielded' in outcome) {
    return { yielded: {} };
  }
  if ('aborted' in outcome) {
    return { aborted: {} };
  }
  return { failed: { stepIndex: outcome.failed.stepIndex, message: outcome.failed.error.message } };
}
