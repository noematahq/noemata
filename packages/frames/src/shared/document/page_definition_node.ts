import type { CachedQuery } from '@noemata/sql/query_node.ts';
import { DocumentDefinitionNode } from './document_definition_node.ts';

/** The definition node of a `*.page.json` document. */
export class PageDefinitionNode extends DocumentDefinitionNode {
  constructor(cached: CachedQuery) {
    super('page_definition', cached);
  }
}
