import type { InternedMark } from '@noemata/sql/interned_mark.ts';
import type { CachedQuery } from '@noemata/sql/query_node.ts';
import {
  connectorTemplateNodes,
  type ConnectorTemplateNode,
} from '../connectors/parameterized_connector_definition_node.ts';
import {
  resourceTemplateNodes,
  type ResourceTemplateNode,
} from '../db/resources/parameterized_resource_definition_node.ts';
import { NO_DEFINITION_NODES, type NodeMerge } from '../document/definition_nodes.ts';
import { DocumentDefinitionNode } from '../document/document_definition_node.ts';
import {
  workflowTemplateNodes,
  type WorkflowTemplateNode,
} from '../workflows/parameterized_workflow_definition_node.ts';

/**
 * The definition node of a templates file: the query definition nodes of its
 * fragments and the node of each resource, connector and workflow template.
 * Block and expression templates have no node.
 */
export class TemplatesFileDefinitionNode extends DocumentDefinitionNode {
  #resourceTemplates: ReadonlyMap<string, ResourceTemplateNode> = NO_DEFINITION_NODES;
  #connectorTemplates: ReadonlyMap<string, ConnectorTemplateNode> = NO_DEFINITION_NODES;
  #workflowTemplates: ReadonlyMap<string, WorkflowTemplateNode> = NO_DEFINITION_NODES;

  constructor(cached: CachedQuery) {
    super('templates_file_definition', cached);
  }

  override markInterned(mark: InternedMark): void {
    super.markInterned(mark);
    mark.value(this.#resourceTemplates);
    mark.value(this.#connectorTemplates);
    mark.value(this.#workflowTemplates);
  }

  /** The node of each resource template, by name. */
  override get resourceTemplates(): ReadonlyMap<string, ResourceTemplateNode> {
    return this.#resourceTemplates;
  }

  /** The node of each connector template, by name. */
  override get connectorTemplates(): ReadonlyMap<string, ConnectorTemplateNode> {
    return this.#connectorTemplates;
  }

  /** The node of each workflow template, by name. */
  override get workflowTemplates(): ReadonlyMap<string, WorkflowTemplateNode> {
    return this.#workflowTemplates;
  }

  override defineEntries(
    root: unknown,
    merge: NodeMerge<TemplatesFileDefinitionNode> | null,
  ): void {
    this.#resourceTemplates = resourceTemplateNodes(root, merge);
    this.#connectorTemplates = connectorTemplateNodes(root, merge);
    this.#workflowTemplates = workflowTemplateNodes(root, merge, this.cached);
  }
}
