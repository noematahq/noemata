import type { InternedMark } from '@noemata/sql/interned_mark.ts';
import type { CachedQuery } from '@noemata/sql/query_node.ts';
import type { ResourceEntryDefinition } from '@noemata/frames-schema/db/resources/resources_file_definition.ts';
import {
  entryDefinitionNodes,
  isAuthoredEntry,
  NO_DEFINITION_NODES,
  type NodeMerge,
} from '../../document/definition_nodes.ts';
import { DocumentDefinitionNode } from '../../document/document_definition_node.ts';
import {
  resourceTemplateNodes,
  type ResourceTemplateNode,
} from './parameterized_resource_definition_node.ts';
import { ResourceDefinitionNode } from './resource_definition_node.ts';

/**
 * The definition node of a resources file: the query definition nodes of its
 * fragments, the definition node of each resource, and the node of each
 * resource template the file declares.
 */
export class ResourcesFileDefinitionNode extends DocumentDefinitionNode {
  /** The key of the map of named entries in a file of the kind. */
  static readonly entriesKey = 'resources';

  #definitions: ReadonlyMap<string, ResourceDefinitionNode<ResourceEntryDefinition>> =
    NO_DEFINITION_NODES;
  #resourceTemplates: ReadonlyMap<string, ResourceTemplateNode> = NO_DEFINITION_NODES;

  constructor(cached: CachedQuery) {
    super('resources_file_definition', cached);
  }

  override markInterned(mark: InternedMark): void {
    super.markInterned(mark);
    mark.value(this.#definitions);
    mark.value(this.#resourceTemplates);
  }

  /** The definition node of each entry, by key. */
  get definitions(): ReadonlyMap<string, ResourceDefinitionNode<ResourceEntryDefinition>> {
    return this.#definitions;
  }

  /** The node of each resource template the file declares, by name. */
  override get resourceTemplates(): ReadonlyMap<string, ResourceTemplateNode> {
    return this.#resourceTemplates;
  }

  override defineEntries(
    root: unknown,
    merge: NodeMerge<ResourcesFileDefinitionNode> | null,
  ): void {
    this.#definitions = entryDefinitionNodes(
      root,
      [ResourcesFileDefinitionNode.entriesKey],
      resourceDefinitionNode,
      merge?.baseValue,
      merge?.base.definitions,
    );
    this.#resourceTemplates = resourceTemplateNodes(root, merge);
  }
}

function resourceDefinitionNode(
  name: string,
  pointer: string,
  entry: unknown,
): ResourceDefinitionNode<ResourceEntryDefinition> | undefined {
  return isAuthoredEntry<ResourceEntryDefinition>(entry)
    ? new ResourceDefinitionNode(name, pointer, entry)
    : undefined;
}
