import type {
  TemplatesDefinition,
  WorkflowTemplate,
} from '@noemata/frames-schema/templates/templates_definition.ts';
import type {
  AuthoredWorkflowDefinition,
  WorkflowDefinition,
} from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { resolveWorkflowSchedule } from '@noemata/frames-schema/workflows/workflow_schedule.ts';
import type { ContextDocument } from '../templates/template_registry.ts';
import { boundUseParameters, usedTemplate } from '../templates/used_template.ts';
import type { MergedDocument } from '../document/merged_document.ts';
import { ParameterizedWorkflowDefinitionNode } from './parameterized_workflow_definition_node.ts';
import type { WorkflowDefinitionNode } from './workflow_definition_node.ts';
import { WorkflowInvocationNode } from './workflow_invocation_node.ts';

/** What a workflow that uses a template resolves to. */
export interface WorkflowTemplateResolution {
  /** The definition with the template's execute and the template record. */
  definition: WorkflowDefinition;
  /**
   * What the workflow executes: the definition node of a `reference`
   * template, or an invocation of a `partial` template with the params of
   * the use.
   */
  node: WorkflowDefinitionNode<WorkflowTemplate> | WorkflowInvocationNode;
}

/**
 * Resolves the authored workflow `authored`, whose definition node `entry`
 * names a template with its `use`, against the templates of `document`, the
 * workflow's own file, and of the template files `sources`. `pinned` is
 * the list of template sources that the resolved definition records. With
 * `validate`, the template is checked against the workflow template schema.
 * Throws a `TemplateParameterError` for a use that the template does not
 * accept, and a `ValidationError` for params that do not match the
 * template's parameter schema.
 */
export function resolveWorkflowTemplate(
  authored: Extract<AuthoredWorkflowDefinition, { use: unknown }>,
  entry: WorkflowDefinitionNode,
  document: MergedDocument<'workflows_file_definition'>,
  sources: readonly ContextDocument[],
  pinned: Array<{ file_id: string; templates: TemplatesDefinition }>,
  { validate }: { validate: boolean },
): WorkflowTemplateResolution {
  const { use, template } = usedTemplate(entry, document, sources, { validate });
  const params = boundUseParameters(use, template);
  const parameterized = template instanceof ParameterizedWorkflowDefinitionNode;
  const body = parameterized ? template.definition : template;
  const { use: _use, ...configuration } = authored;
  return {
    definition: {
      ...configuration,
      schedule: resolveWorkflowSchedule(configuration.schedule),
      execute: body.definition.execute,
      template_sources: pinned,
      template: { ref: use.ref, params },
    },
    node: parameterized ? new WorkflowInvocationNode(template, params) : template,
  };
}
