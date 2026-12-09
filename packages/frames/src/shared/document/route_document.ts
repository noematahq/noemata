import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { BlockPageInput } from '@noemata/frames-schema/blocks/nodes/blocks/page/page_schema.ts';
import type { PageRoutes } from '@noemata/frames-schema/document/page_definition.ts';
import { sectionBlockOf } from '@noemata/frames/shared/document/page_definition.ts';
import type { MergedDocument } from './merged_document.ts';

/**
 * The document a route renders: the page that serves the route, or the frame
 * at the route's id when no page does. A render reads the path, the templates
 * and the definition node of either kind; the view it renders against is
 * resolved and passed separately.
 */
export type RouteDocument = MergedDocument<'frame_definition'> | MergedDocument<'page_definition'>;

/**
 * The page `document` renders, or `undefined` when `document` is a frame.
 *
 * `section` names a key in the page's `routes.children` and yields that
 * section's block instead. A section stays a fragment of its page's document rather than being
 * split into one of its own, so its blocks resolve their source location back to
 * the file they were authored in and reach that file's `templates`.
 */
export function pageOf(
  document: RouteDocument,
  section?: string,
): Block | BlockPageInput | undefined {
  if (document.kind !== 'page_definition') {
    return undefined;
  }
  if (section === undefined) {
    return document.definition.page;
  }
  const declared = document.definition.routes?.children?.[section];
  return declared === undefined ? undefined : sectionBlockOf(declared);
}

/**
 * The `routes` `document` declares, or `undefined` when it declares none — a
 * frame, or a page with no sections.
 */
export function routesOf(document: RouteDocument): PageRoutes | undefined {
  return document.kind === 'page_definition' ? document.definition.routes : undefined;
}
