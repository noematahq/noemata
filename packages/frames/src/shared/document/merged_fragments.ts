import {
  readUseRef,
  templateRefFile,
  templateUseForKey,
  type DeclarationUseSite,
  type DocumentRefs,
  type TemplateUseSite,
} from '../templates/walk_use_refs.ts';
import type { DocumentIssue } from '../store/frame_store_errors.ts';
import type { DocumentDefinitionNode } from './document_definition_node.ts';
import { indexDocumentValue } from './fragment_analysis.ts';
import { valueAtPointer } from './value_at_pointer.ts';

/** What a merge reads of its base document and of its overlay. */
interface MergeSource {
  readonly path: string;
  readonly refs: DocumentRefs;
  /** The value of the document: the parsed value of a file, or the merged value of an earlier merge. */
  readonly definition: unknown;
  /** The definition nodes the document built. */
  readonly definitionNode: DocumentDefinitionNode;
  /** The issues the document found while it materialized, or those its merge kept. */
  readonly materializationIssues: readonly DocumentIssue[];
  getPointer(fragment: object): string | undefined;
}

/**
 * Calls `keep` with each of the `sites` of `source` whose value the merged
 * value still holds, and with that value. A site of the base is skipped when
 * `overlay` sets the value, since the overlay's own sites cover that value.
 */
function eachSurviving<S extends { pointer: string }>(
  sites: readonly S[],
  source: MergeSource,
  merged: object,
  overlay: MergeSource | null,
  keep: (site: S, value: unknown) => void,
): void {
  for (const site of sites) {
    if (overlay !== null && valueAtPointer(overlay.definition, site.pointer) !== undefined) {
      continue;
    }
    const value = valueAtPointer(merged, site.pointer);
    if (value === valueAtPointer(source.definition, site.pointer)) {
      keep(site, value);
    }
  }
}

/**
 * The materialization issues of `base` and `overlay` for the values that
 * `merged`, their merged value, holds, the base's first.
 *
 * - An issue of the base is kept when the overlay states no value at the
 *   issue's pointer and the merged value there is the base's.
 * - An issue of the overlay is kept when the merged value at the issue's
 *   pointer is the overlay's value, or a value that the merge built from the
 *   values of both files. It is dropped when the merge did not take the
 *   overlay's value: the merged value has none at the pointer, or holds the
 *   base's.
 */
export function survivingIssues(
  base: MergeSource,
  overlay: MergeSource,
  merged: object,
): readonly DocumentIssue[] {
  const inherited = base.materializationIssues;
  const own = overlay.materializationIssues;
  if (inherited.length === 0 && own.length === 0) {
    return inherited;
  }
  const issues: DocumentIssue[] = [];
  eachSurviving(inherited, base, merged, overlay, (issue) => {
    issues.push(issue);
  });
  for (const issue of own) {
    const value = valueAtPointer(merged, issue.pointer);
    if (
      value !== undefined &&
      (value === valueAtPointer(overlay.definition, issue.pointer) ||
        value !== valueAtPointer(base.definition, issue.pointer))
    ) {
      issues.push(issue);
    }
  }
  return issues;
}

/**
 * The pointer that a source document or the merge recorded for `value`. A
 * merge keeps the objects of its sources, so a fragment has its pointer in
 * the map of the one file that authored it.
 */
function recordedPointer(
  value: object,
  base: MergeSource,
  overlay: MergeSource,
  pointers: WeakMap<object, string>,
): string | undefined {
  return base.getPointer(value) ?? overlay.getPointer(value) ?? pointers.get(value);
}

/**
 * Fills what a merged document derives from `merged`, the merged value of
 * `base` and `overlay`, from its analysis index, which holds the indexed
 * subtrees of both documents:
 *
 * - `fragments` and `pointers` take each fragment of the merged value with
 *   the pointer its source document authored it at, or its pointer in the
 *   merged value for a fragment that the merge created.
 * - `refs` takes the template files of each `use` fragment, and the
 *   declaration uses and the Markdown template uses that survive the merge
 *   with their template files.
 * - `definitionNode` adopts the query definition node that `base` or
 *   `overlay` built for each fragment, and builds the entry and template
 *   nodes of the merged value. An entry or template that the overlay leaves
 *   unchanged keeps the node the base built.
 */
export function indexMerge(
  base: MergeSource,
  overlay: MergeSource,
  merged: object,
  refs: DocumentRefs,
  definitionNode: DocumentDefinitionNode,
  fragments: Map<string, object>,
  pointers: WeakMap<object, string>,
): void {
  const collectRef = (ref: string, files = refs.templateFiles) => {
    const file = templateRefFile(ref);
    if (file !== null && file !== base.path) {
      (files as Set<string>).add(file);
    }
  };
  // A document records its declaration uses when it parses, so a merge restates
  // no rule of where a file kind declares a `use`. The ref is read from the
  // merged value that the site's walk returns.
  const keepDeclarationUse = (site: DeclarationUseSite, use: unknown) => {
    (refs.declarationUses as DeclarationUseSite[]).push(site);
    const ref = readUseRef(use);
    if (ref !== undefined) {
      collectRef(ref, site.lazy ? refs.lazyTemplateFiles : refs.templateFiles);
    }
  };
  eachSurviving(base.refs.declarationUses, base, merged, overlay, keepDeclarationUse);
  eachSurviving(overlay.refs.declarationUses, overlay, merged, null, keepDeclarationUse);
  // A use in a Markdown cell is no fragment of the merged value, so its file is read from the site.
  const keepMarkdownUse = (site: TemplateUseSite) => {
    (refs.markdownTemplateUses as TemplateUseSite[]).push(site);
    collectRef(site.ref, site.lazy ? refs.lazyTemplateFiles : refs.templateFiles);
  };
  eachSurviving(overlay.refs.markdownTemplateUses, overlay, merged, null, keepMarkdownUse);
  eachSurviving(base.refs.markdownTemplateUses, base, merged, overlay, keepMarkdownUse);
  const analysis = indexDocumentValue(merged);
  for (const { key, input, pointer, fragment, dataDepth } of analysis.occurrences()) {
    const authored =
      recordedPointer(fragment, base, overlay, pointers) ??
      (input !== null && typeof input === 'object'
        ? recordedPointer(input, base, overlay, pointers)
        : undefined) ??
      pointer;
    fragments.set(authored, fragment);
    pointers.set(fragment, authored);
    // A query fragment that survives the merge keeps the node its source file built.
    definitionNode.adopt(key, input, base.definitionNode, overlay.definitionNode);
    const use = templateUseForKey(key);
    const ref = use === null ? undefined : readUseRef(input);
    if (ref !== undefined && dataDepth === 0) {
      collectRef(ref, use?.lazy ? refs.lazyTemplateFiles : refs.templateFiles);
    }
  }
  definitionNode.defineEntries(merged, { base: base.definitionNode, baseValue: base.definition });
}
