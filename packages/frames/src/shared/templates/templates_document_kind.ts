import { declarationContext } from '../document/authored_context.ts';
import { documentKind } from '../document/document_kinds.ts';
import { templatesContext } from './template_materialization.ts';
import { TemplatesFileDefinitionNode } from './templates_file_definition_node.ts';

const templatesFileContext = declarationContext({ templates: templatesContext });

/**
 * The file kind of `*.templates.json`. A document of the kind builds a
 * `TemplatesFileDefinitionNode`, which holds the node of each resource,
 * connector and workflow template the file declares.
 */
export const templatesDocumentKind = documentKind({
  kind: 'templates_file_definition',
  rootContext: templatesFileContext,
  entriesKey: null,
  definitionNode: (cached) => new TemplatesFileDefinitionNode(cached),
});
