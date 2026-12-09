import { templatesContext } from '../templates/template_materialization.ts';
import { dataContext, declarationContext, valueContext } from './authored_context.ts';
import { documentKind } from './document_kinds.ts';
import { PageDefinitionNode } from './page_definition_node.ts';

/**
 * The page body and route bodies hold nodes. The templates property provides
 * contexts for each declared template kind. Unlisted properties have unknown
 * context.
 */
const pageContext = declarationContext({
  page: valueContext,
  templates: templatesContext,
  routes: valueContext,
  settings: dataContext,
  provenance: dataContext,
});

/**
 * The file kind of `*.page.json`. A document of the kind builds a
 * `PageDefinitionNode`, which holds the query definition node of each query
 * expression of the page and its sections.
 */
export const pageDocumentKind = documentKind({
  kind: 'page_definition',
  rootContext: pageContext,
  entriesKey: null,
  definitionNode: (cached) => new PageDefinitionNode(cached),
});
