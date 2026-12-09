import type { AlertRetireReason } from '@noemata/frames/shared/workflows/detection/alert_config.ts';
import {
  alertRetirementDefinition,
  readAlertRetirement,
} from '@noemata/frames/shared/workflows/detection/alert_retirement.ts';
import { DETECTION_ALERT_ATTRIBUTES } from '@noemata/frames/shared/workflows/records/detection_attributes.ts';
import type { WorkflowRuntimeHost } from '@noemata/frames/shared/workflows/runtime/workflow_runtime_host.ts';
import type { EncodedStepValue } from '@noemata/frames/shared/workflows/runtime/step_value_codec.ts';
import { SCOPE_ATTRIBUTES } from '@noemata/frames-schema/workflows/records/record_names.ts';
import { ensureError } from '@noemata/std/error.ts';
import { METER_SCOPE_WORKFLOWS, withActiveSpan } from '@noemata/telemetry';
import type { Logger } from '@noemata/telemetry/logger';
import type { WorkflowExecutorPool } from './workflow_executor_pool.ts';

/** The length of the window a retirement run evaluates in, ending at `at`. */
const RETIREMENT_WINDOW_MS = 60_000;

/**
 * Emits a `retired` transition at `at` for each firing alert instance in
 * `state`. A failed retirement run is logged, so it never blocks the
 * workflow's next run.
 *
 * A retirement has no host frame. Its run reads an instance on the runtime
 * host's instance of the empty view, so an engine builds its compiler facts
 * for that view once and not for each retirement.
 */
export async function retireWorkflowAlerts(options: {
  pool: WorkflowExecutorPool;
  /** Builds the retirement workflow and leases the instance that the retirement runs. */
  leaseBuilt: WorkflowRuntimeHost['leaseBuilt'];
  runId: string;
  workflowRef: string;
  /** The workflow's title, recorded on the retirement records. */
  title: string;
  state: { entries: Record<string, EncodedStepValue> };
  reason: AlertRetireReason;
  at: Date;
  logger: Logger;
  signal: AbortSignal;
}): Promise<void> {
  const { workflowRef, state, reason, at, logger } = options;
  const retirement = readAlertRetirement(state.entries);
  if ('none' in retirement) {
    return;
  }
  if ('unsupported' in retirement) {
    logger.warn(
      { workflowRef, reason, firing: retirement.unsupported.firing },
      'Open alerts were not retired because their state has no retirement context that this version reads',
    );
    return;
  }
  await withActiveSpan(
    'workflow.retire',
    {
      scope: METER_SCOPE_WORKFLOWS,
      attributes: {
        [SCOPE_ATTRIBUTES.workflowRef]: workflowRef,
        [DETECTION_ALERT_ATTRIBUTES.reason]: reason,
      },
    },
    async () => {
      try {
        using lease = options.leaseBuilt(
          alertRetirementDefinition({
            context: retirement.ready.context,
            reason,
            title: options.title,
          }),
          { ref: workflowRef, contextDocuments: [] },
        );
        const outcome = await options.pool.execute({
          runId: options.runId,
          workflowRef,
          instance: lease.instance,
          trigger: { schedule: { occurrence: at.toISOString(), phaseMs: 0 } },
          window: {
            from: new Date(at.getTime() - RETIREMENT_WINDOW_MS).toISOString(),
            to: at.toISOString(),
            interval_ms: RETIREMENT_WINDOW_MS,
          },
          state,
          completed: [],
          progress: null,
          signal: options.signal,
          onStepCompleted: async () => {},
          onProgress: async () => {},
        });
        if ('failed' in outcome) {
          throw outcome.failed.error;
        }
        if ('completed' in outcome) {
          logger.info(
            { workflowRef, reason, retired: retirement.ready.firing },
            'Retired open alerts',
          );
        }
      } catch (error) {
        logger.warn(ensureError(error), `Failed to retire the open alerts of ${workflowRef}`);
      }
    },
  );
}
