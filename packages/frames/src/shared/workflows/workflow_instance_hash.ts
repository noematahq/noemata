import { connectorTemplateDependencies, executionConnectors } from './workflow_connector_calls.ts';
import { computeWorkflowHash } from './workflow_hash.ts';
import type { WorkflowInstanceNode } from './workflow_instance_node.ts';
import { workflowTemplateDependencies } from './workflow_template_dependencies.ts';

/**
 * The executable fingerprint of the workflow of `instance` on its host: its
 * execute, schedule, template parameters, connectors, and the template
 * definitions they reference. The instance keeps the hash, so the runs of a
 * workflow on one host compute it once.
 */
export function workflowHashOf(instance: WorkflowInstanceNode): string {
  return instance.workflowHash(hashOfExecution);
}

function hashOfExecution(instance: WorkflowInstanceNode): string {
  const { workflow } = instance;
  const { definition } = workflow;
  const { execute } = workflow.source;
  const connectors = executionConnectors(definition, workflow.path);
  return computeWorkflowHash({
    execute,
    schedule: definition.schedule,
    params: definition.template?.params,
    templates: {
      ...workflowTemplateDependencies(execute, instance),
      ...connectorTemplateDependencies(definition, connectors),
    },
    connectors,
  });
}
