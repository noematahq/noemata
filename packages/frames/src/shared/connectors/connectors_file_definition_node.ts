import type { InternedMark } from '@noemata/sql/interned_mark.ts';
import type { CachedQuery } from '@noemata/sql/query_node.ts';
import type { ConnectorEntryDefinition } from '@noemata/frames-schema/connectors/connectors_file_definition.ts';
import {
  entryDefinitionNodes,
  isAuthoredEntry,
  NO_DEFINITION_NODES,
  type NodeMerge,
} from '../document/definition_nodes.ts';
import { DocumentDefinitionNode } from '../document/document_definition_node.ts';
import { ConnectorDefinitionNode } from './connector_definition_node.ts';
import {
  connectorTemplateNodes,
  type ConnectorTemplateNode,
} from './parameterized_connector_definition_node.ts';

/**
 * The definition node of a connectors file: the query definition nodes of its
 * fragments, the definition node of each connector, and the node of each
 * connector template the file declares.
 */
export class ConnectorsFileDefinitionNode extends DocumentDefinitionNode {
  /** The key of the map of named entries in a file of the kind. */
  static readonly entriesKey = 'connectors';

  #definitions: ReadonlyMap<string, ConnectorDefinitionNode<ConnectorEntryDefinition>> =
    NO_DEFINITION_NODES;
  #connectorTemplates: ReadonlyMap<string, ConnectorTemplateNode> = NO_DEFINITION_NODES;

  constructor(cached: CachedQuery) {
    super('connectors_file_definition', cached);
  }

  override markInterned(mark: InternedMark): void {
    super.markInterned(mark);
    mark.value(this.#definitions);
    mark.value(this.#connectorTemplates);
  }

  /** The definition node of each entry, by key. */
  get definitions(): ReadonlyMap<string, ConnectorDefinitionNode<ConnectorEntryDefinition>> {
    return this.#definitions;
  }

  /** The node of each connector template the file declares, by name. */
  override get connectorTemplates(): ReadonlyMap<string, ConnectorTemplateNode> {
    return this.#connectorTemplates;
  }

  override defineEntries(
    root: unknown,
    merge: NodeMerge<ConnectorsFileDefinitionNode> | null,
  ): void {
    this.#definitions = entryDefinitionNodes(
      root,
      [ConnectorsFileDefinitionNode.entriesKey],
      connectorDefinitionNode,
      merge?.baseValue,
      merge?.base.definitions,
    );
    this.#connectorTemplates = connectorTemplateNodes(root, merge);
  }
}

function connectorDefinitionNode(
  name: string,
  pointer: string,
  entry: unknown,
): ConnectorDefinitionNode<ConnectorEntryDefinition> | undefined {
  return isAuthoredEntry<ConnectorEntryDefinition>(entry)
    ? new ConnectorDefinitionNode(name, pointer, entry)
    : undefined;
}
