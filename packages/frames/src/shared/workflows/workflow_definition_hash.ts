import type { WorkflowDefinition } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { recordEventId } from './records/record_ids.ts';
import type { WorkflowInstanceNode } from './workflow_instance_node.ts';
import { parsedViewText, workflowViewHash } from './workflow_view_hash.ts';

/**
 * The hash of the resolved workflow definition without `schedule.phase` and
 * of the query semantics of its host view. A run reuses its saved
 * continuation only while this hash is unchanged. The instance keeps the
 * hash, so the occurrences of a workflow on one host compute it once.
 */
export function workflowDefinitionHash(instance: WorkflowInstanceNode): string {
  return instance.definitionHash(hashOfInstance);
}

function hashOfInstance(instance: WorkflowInstanceNode): string {
  return computeWorkflowDefinitionHash(
    instance.workflow.definition,
    workflowViewHash(instance.view),
  );
}

/**
 * Computes the hash that {@link workflowDefinitionHash} keeps, for a reader
 * that lists workflows without running them, such as the catalog, which has
 * no instance. `viewHash` is the hash of the host view (`workflowViewHash`),
 * or `null` without a host route.
 */
export function computeWorkflowDefinitionHash(
  definition: WorkflowDefinition,
  viewHash: string | null,
): string {
  return recordEventId({ definition: withoutPhase(definition), view: viewHash });
}

/**
 * The value that {@link workflowDefinitionHash} identifies, with the host view
 * as the parsed JSON of `viewText` (from `workflowViewText`) in place of its
 * hash.
 */
export function normalizedWorkflowDefinition(
  definition: WorkflowDefinition,
  viewText: string | null,
): unknown {
  return { definition: withoutPhase(definition), view: parsedViewText(viewText) };
}

/** The definition without `schedule.phase`, which changes when a run starts and not what it evaluates. */
function withoutPhase(definition: WorkflowDefinition): WorkflowDefinition {
  if (definition.schedule === false || definition.schedule.phase === undefined) {
    return definition;
  }
  const { phase: _phase, ...schedule } = definition.schedule;
  return { ...definition, schedule };
}
