import type { ResourceTemplate } from '@noemata/frames-schema/db/resources/resources_file_definition.ts';
import {
  templateDefinitionNodes,
  type NodeMerge,
  type TemplatePartial,
} from '../../document/definition_nodes.ts';
import { ParameterizedDefinitionNode } from '../../templates/parameterized_definition_node.ts';
import { ResourceDefinitionNode } from './resource_definition_node.ts';

/** A `partial` resource template: a resource of one kind with unbound parameters. */
export class ParameterizedResourceDefinitionNode extends ParameterizedDefinitionNode<
  'parameterized_resource_definition',
  ResourceTemplate,
  ResourceDefinitionNode<ResourceTemplate>
> {
  constructor(
    name: string,
    partial: TemplatePartial<ResourceTemplate>,
    definition: ResourceDefinitionNode<ResourceTemplate>,
  ) {
    super('parameterized_resource_definition', { name, partial, definition });
  }
}

/** The node of a resource template: the body of a `reference`, or a `partial`. */
export type ResourceTemplateNode =
  ResourceDefinitionNode<ResourceTemplate> | ParameterizedResourceDefinitionNode;

/** A definition node that holds the resource template nodes of its document. */
export interface ResourceTemplatesHolder {
  readonly resourceTemplates: ReadonlyMap<string, ResourceTemplateNode>;
}

const BUILD = {
  definition: (name: string, pointer: string, body: ResourceTemplate) =>
    new ResourceDefinitionNode(name, pointer, body),
  parameterized: (
    name: string,
    partial: TemplatePartial<ResourceTemplate>,
    definition: ResourceDefinitionNode<ResourceTemplate>,
  ) => new ParameterizedResourceDefinitionNode(name, partial, definition),
};

/**
 * Builds the node of each resource template in `templates.resources` of
 * `root`, the parsed value of a document, by name. A merge keeps the base's
 * node of each unchanged template.
 */
export function resourceTemplateNodes(
  root: unknown,
  merge: NodeMerge<ResourceTemplatesHolder> | null,
): ReadonlyMap<string, ResourceTemplateNode> {
  return templateDefinitionNodes(
    root,
    'resources',
    BUILD,
    merge?.baseValue,
    merge?.base.resourceTemplates,
  );
}
