import { fromExternalVariant } from '@noemata/std/variant.ts';
import type {
  NormalizedWorkflowExecute,
  WorkflowDefinition,
} from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { normalizeWorkflowExecute } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import type { DetectionDefinition } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import {
  mergeThen,
  normalizeThen,
  type WorkflowBranches,
} from '@noemata/frames-schema/workflows/workflow_then.ts';

/** Detector attachments override workflow attachments with the same name. */
export function workflowBranches(
  definition: Partial<Pick<WorkflowDefinition, 'execute' | 'then'>>,
): WorkflowBranches {
  const execute =
    definition.execute === undefined ? undefined : normalizeWorkflowExecute(definition.execute);
  const detector =
    execute !== undefined && 'detect' in execute
      ? fromExternalVariant(execute.detect).value
      : undefined;
  return normalizeThen(mergeThen(definition.then, detector?.then));
}

/** Exclude delivery configuration from detector identity and carried-state compatibility. */
export function withoutWorkflowBranches(
  execute: NormalizedWorkflowExecute,
): NormalizedWorkflowExecute {
  if (!('detect' in execute)) {
    return execute;
  }
  const { type: kind, value: detector } = fromExternalVariant(execute.detect);
  if (detector.then === undefined) {
    return execute;
  }
  const { then: _then, ...evaluation } = detector;
  return { detect: { [kind]: evaluation } as DetectionDefinition };
}
