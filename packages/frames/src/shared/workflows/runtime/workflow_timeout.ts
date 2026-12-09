import type { WorkflowDefinition } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { parseWorkflowDuration } from '@noemata/frames-schema/workflows/workflow_duration.ts';
import type { WorkflowRunWindow } from './run_window.ts';

/** Default execution deadline for a run without a schedule or evaluation window. */
export const DEFAULT_UNSCHEDULED_WORKFLOW_TIMEOUT_MS = 60_000;

/**
 * Resolve the execution budget for one run. A scheduled run cannot consume
 * more than its current cadence interval: beyond that point the next
 * occurrence is due and a stateful workflow starts accumulating lag. An
 * authored timeout can make the budget stricter when a shorter duration is
 * already pathological for that workflow.
 */
export function workflowTimeoutMs(
  definition: WorkflowDefinition,
  window: WorkflowRunWindow | null,
): number {
  const configured =
    definition.timeout === undefined
      ? Number.POSITIVE_INFINITY
      : parseWorkflowDuration(definition.timeout);
  const cadence =
    definition.schedule === false
      ? Number.POSITIVE_INFINITY
      : (window?.interval_ms ?? Number.POSITIVE_INFINITY);
  const timeoutMs = Math.min(configured, cadence);
  return Number.isFinite(timeoutMs) ? timeoutMs : DEFAULT_UNSCHEDULED_WORKFLOW_TIMEOUT_MS;
}
