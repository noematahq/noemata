import type { DetectionNode } from '../workflows/detection/detection_node.ts';
import type { WorkflowDefinitionNode } from '../workflows/workflow_definition_node.ts';
import { workflowDetectionStep } from '../workflows/workflow_detection_step.ts';
import type { WorkflowInvocationNode } from '../workflows/workflow_invocation_node.ts';

/**
 * The detection node of the workflow that `workflow` defines. Throws a
 * `TypeError` for a workflow whose execute is not a detection, and the
 * `DetectionConfigError` of a detection that cannot be lowered.
 */
export function workflowDetectionNode(
  workflow: WorkflowDefinitionNode | WorkflowInvocationNode,
): DetectionNode {
  const step = workflowDetectionStep(workflow);
  if (step === null) {
    throw new TypeError('A detection node requires a workflow whose execute is a detection.');
  }
  if ('error' in step) {
    throw step.error;
  }
  return step.node;
}
