import type { TemplatesDefinition } from '@noemata/frames-schema/templates/templates_definition.ts';
import type { SourceDocument } from '../document/source_document.ts';
import { valueAtPointer } from '../document/value_at_pointer.ts';
import { normalizeTemplateRef } from '../templates/template_ref.ts';
import {
  readUseRef,
  templateRefFile,
  templateUseSites,
  type TemplateUseSite,
} from '../templates/walk_use_refs.ts';
import type { DocumentIssue } from './frame_store_errors.ts';

/**
 * Returns an issue for each block or expression template use in `document`,
 * including uses in literal Markdown text and `{ use }` workflow guides, when
 * the ref names a template that `templates` does not declare. `templates` is
 * `undefined` for a file kind that declares no block or expression templates.
 */
export function localTemplateIssues(
  document: Pick<SourceDocument<unknown>, 'path' | 'definition' | 'refs'>,
  templates: Pick<TemplatesDefinition, 'blocks' | 'expressions'> | undefined,
): DocumentIssue[] {
  const issues: DocumentIssue[] = [];
  for (const site of documentTemplateUseSites(document)) {
    const ref = normalizeTemplateRef(site.ref, site.kind);
    if (templateRefFile(ref) !== document.path) {
      continue;
    }
    const marker = site.kind === 'block' ? '#/block/' : '#/expr/';
    const index = ref.indexOf(marker);
    const declared = site.kind === 'block' ? templates?.blocks : templates?.expressions;
    if (
      index !== -1 &&
      declared !== undefined &&
      Object.hasOwn(declared, ref.slice(index + marker.length))
    ) {
      continue;
    }
    issues.push({
      kind: 'missing_ref_target',
      message: `References template "${ref}", which this file does not declare`,
      pointer: site.pointer,
    });
  }
  return issues;
}

/**
 * Returns the block and expression template uses in `document`: uses outside
 * literal data, uses in literal Markdown text, and the block templates that
 * the document's declarations use, such as `{ use }` workflow guides.
 */
export function documentTemplateUseSites(
  document: Pick<SourceDocument<unknown>, 'definition' | 'refs'>,
): TemplateUseSite[] {
  return [
    ...templateUseSites(document.definition),
    ...document.refs.markdownTemplateUses,
    ...declaredBlockUseSites(document),
  ];
}

/**
 * The block template use of each declaration use of `document` that names a
 * block template. The document records where its file kind declares one, and
 * the ref is read from the document's value.
 */
function declaredBlockUseSites({
  definition,
  refs,
}: Pick<SourceDocument<unknown>, 'definition' | 'refs'>): TemplateUseSite[] {
  return refs.declarationUses.flatMap(({ kind, lazy, pointer }) => {
    if (kind !== 'block') {
      return [];
    }
    const ref = readUseRef(valueAtPointer(definition, pointer));
    return ref === undefined ? [] : [{ ref, kind, lazy, pointer }];
  });
}
