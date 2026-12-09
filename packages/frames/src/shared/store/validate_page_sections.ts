import { escapePointerSegment } from '@noemata/cwd/json';
import type { MergedDocument } from '../document/merged_document.ts';
import { parseFrameId } from './frame_id.ts';
import type { DocumentIssue } from './frame_store_errors.ts';
import { matchRoute, type RouteTrie } from './route_trie.ts';

/**
 * Every `@block/tabs` `children` arm the page declares, paired with the pointer
 * addressing its key list.
 *
 * A fragment is one single-key block object, so the arm is read straight off
 * it. The key list is checked for shape rather than trusted: a page reaches
 * validation whether or not it passed the schema, and a malformed `children`
 * belongs to the schema's report, not this one.
 */
function* sectionStripsOf(
  document: MergedDocument<'page_definition'>,
): Generator<[string, readonly unknown[]]> {
  for (const [pointer, fragment] of document.getFragments()) {
    const input = (fragment as Record<string, unknown>)['@block/tabs'];
    if (typeof input !== 'object' || input === null) {
      continue;
    }
    const keys = (input as { children?: unknown }).children;
    if (Array.isArray(keys)) {
      yield [`${pointer}/${escapePointerSegment('@block/tabs')}/children`, keys];
    }
  }
}

/**
 * What a page declares about its own sections: `routes.default` names one of
 * them, no section key is a route a file already defines, and every key an
 * `@block/tabs` strip names is one of its children.
 *
 * Pure, and needs no document beyond the page itself — a section is declared in
 * `routes.children`, so every rule reads what the caller already loaded plus
 * the trie.
 *
 * `pageId` is also the route the page serves, and its `{Name}` segments match through the trie's
 * dynamic branch, so a section under a parameterized page is checked as
 * authored.
 */
export function validatePageSections(
  document: MergedDocument<'page_definition'>,
  pageId: string,
  trie: RouteTrie,
): DocumentIssue[] {
  const routes = document.definition.routes;
  const issues: DocumentIssue[] = [];

  if (routes?.default !== undefined && routes.children?.[routes.default] === undefined) {
    issues.push({
      kind: 'default_child_not_found',
      message: `Page "${pageId}" names routes.default "${routes.default}", which is not one of its children`,
      pointer: '/routes/default',
    });
  }

  const segments = parseFrameId(pageId);
  for (const key of Object.keys(routes?.children ?? {})) {
    // A file-defined route wins the path, so this section would never render.
    if (matchRoute(trie, [...segments, key]) !== null) {
      issues.push({
        kind: 'section_shadowed_by_route',
        message: `Section "${key}" of page "${pageId}" is also a route defined by a file, which serves that path instead`,
        pointer: `/routes/children/${escapePointerSegment(key)}`,
      });
    }
  }

  for (const [pointer, keys] of sectionStripsOf(document)) {
    for (const [index, key] of keys.entries()) {
      if (typeof key === 'string' && routes?.children?.[key] === undefined) {
        issues.push({
          kind: 'tab_section_not_found',
          message: `Tab "${key}" of page "${pageId}" is not one of its children, so it would have nowhere to go`,
          pointer: `${pointer}/${index}`,
        });
      }
    }
  }

  return issues;
}
