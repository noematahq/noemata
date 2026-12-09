import type { CachedQuery } from '@noemata/sql/query_node.ts';
import type { WorkflowTemplate } from '@noemata/frames-schema/templates/templates_definition.ts';
import {
  templateDefinitionNodes,
  type NodeMerge,
  type TemplatePartial,
} from '../document/definition_nodes.ts';
import { ParameterizedDefinitionNode } from '../templates/parameterized_definition_node.ts';
import { WorkflowDefinitionNode } from './workflow_definition_node.ts';

/**
 * A `partial` workflow template: an execute with unbound params. Every
 * workflow that uses the template reads the node through a
 * `WorkflowInvocationNode`. The definition node of the body keeps what
 * is the same for every use: the normalized execute, the detection node, and
 * the settings and parts of a detection whose settings hold no expression. It
 * keeps them from the first read.
 */
export class ParameterizedWorkflowDefinitionNode extends ParameterizedDefinitionNode<
  'parameterized_workflow_definition',
  WorkflowTemplate,
  WorkflowDefinitionNode<WorkflowTemplate>
> {
  constructor(
    name: string,
    partial: TemplatePartial<WorkflowTemplate>,
    definition: WorkflowDefinitionNode<WorkflowTemplate>,
  ) {
    super('parameterized_workflow_definition', { name, partial, definition });
  }
}

/** The node of a workflow template: the body of a `reference`, or a `partial`. */
export type WorkflowTemplateNode =
  WorkflowDefinitionNode<WorkflowTemplate> | ParameterizedWorkflowDefinitionNode;

/** A definition node that holds the workflow template nodes of its document. */
export interface WorkflowTemplatesHolder {
  readonly workflowTemplates: ReadonlyMap<string, WorkflowTemplateNode>;
}

/**
 * Builds the node of each workflow template in `templates.workflows` of
 * `root`, the parsed value of a document, by name. A merge keeps the base's
 * node of each unchanged template. `cached` are the builders of the document
 * (`DocumentDefinitionNode.cached`), which each definition node lowers with.
 */
export function workflowTemplateNodes(
  root: unknown,
  merge: NodeMerge<WorkflowTemplatesHolder> | null,
  cached: CachedQuery,
): ReadonlyMap<string, WorkflowTemplateNode> {
  return templateDefinitionNodes(
    root,
    'workflows',
    {
      definition: (name: string, pointer: string, body: WorkflowTemplate) =>
        new WorkflowDefinitionNode(name, pointer, body, null, cached),
      parameterized: (
        name: string,
        partial: TemplatePartial<WorkflowTemplate>,
        definition: WorkflowDefinitionNode<WorkflowTemplate>,
      ) => new ParameterizedWorkflowDefinitionNode(name, partial, definition),
    },
    merge?.baseValue,
    merge?.base.workflowTemplates,
  );
}
