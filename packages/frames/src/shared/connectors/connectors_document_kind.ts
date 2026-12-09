import { declarationContext, entriesWithUseContext } from '../document/authored_context.ts';
import { documentKind } from '../document/document_kinds.ts';
import { templatesContext } from '../templates/template_materialization.ts';
import { ConnectorsFileDefinitionNode } from './connectors_file_definition_node.ts';

/** A connectors file declares named connectors and connector templates. */
const connectorsFileContext = declarationContext({
  connectors: entriesWithUseContext,
  templates: templatesContext,
});

/**
 * The file kind of `*.connectors.json`. A document of the kind builds a
 * `ConnectorsFileDefinitionNode`, which holds the definition node of each
 * connector and the node of each connector template the file declares.
 */
export const connectorsDocumentKind = documentKind({
  kind: 'connectors_file_definition',
  rootContext: connectorsFileContext,
  entriesKey: ConnectorsFileDefinitionNode.entriesKey,
  definitionNode: (cached) => new ConnectorsFileDefinitionNode(cached),
});
