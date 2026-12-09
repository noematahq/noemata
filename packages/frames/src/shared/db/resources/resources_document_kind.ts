import { declarationContext, entriesWithUseContext } from '../../document/authored_context.ts';
import { documentKind } from '../../document/document_kinds.ts';
import { templatesContext } from '../../templates/template_materialization.ts';
import { ResourcesFileDefinitionNode } from './resources_file_definition_node.ts';

/** A resources file declares named resources and resource templates. */
const resourcesFileContext = declarationContext({
  resources: entriesWithUseContext,
  templates: templatesContext,
});

/**
 * The file kind of `*.resources.json`. A document of the kind builds a
 * `ResourcesFileDefinitionNode`, which holds the definition node of each
 * resource and the node of each resource template the file declares.
 */
export const resourcesDocumentKind = documentKind({
  kind: 'resources_file_definition',
  rootContext: resourcesFileContext,
  entriesKey: ResourcesFileDefinitionNode.entriesKey,
  definitionNode: (cached) => new ResourcesFileDefinitionNode(cached),
});
