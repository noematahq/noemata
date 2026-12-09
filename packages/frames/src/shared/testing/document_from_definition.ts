import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import type { DocumentKind, DocumentKindName, DocumentKinds } from '../document/document_kinds.ts';
import { MergedDocument } from '../document/merged_document.ts';

/**
 * The document of the file kind `kind` at `options.path` whose text is the
 * JSON of `definition`, indented by two spaces. A test, a fixture or a story
 * authors a definition as a typed value, where the store parses the text of a
 * file. The document builds its query nodes in {@link testInterning}, where a
 * store's document builds them in the table of the store.
 */
export function documentFromDefinition<K extends DocumentKindName>(
  kind: DocumentKind<K>,
  definition: DocumentKinds[K]['definition'],
  options: { path: string },
): MergedDocument<K> {
  return MergedDocument.fromText(kind, JSON.stringify(definition, null, 2), {
    path: options.path,
    cached: testInterning.cached,
  });
}
