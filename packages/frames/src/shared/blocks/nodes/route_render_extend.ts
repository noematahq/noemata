import type { ContextExtend } from '@noemata/frames-schema/blocks/nodes/blocks/context/context_extend_schema.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import type { RouteSectionLevel } from '../../store/frame_store.ts';
import {
  ROUTE_DESCENT_CONTEXT_KEY,
  FRAME_ID_CONTEXT_KEY,
  type RouteDescentEntry,
} from '../runtime/route_context.ts';

/**
 * The context entries a render host publishes about the route it is rendering,
 * for `Engine.render`'s `extend`.
 *
 * A host mounts the page and publishes the section below it, which that page's
 * `@block/outlet` renders. Every host does both, so `noemata run`, `noemata
 * screenshot` and the app show one URL the same way.
 *
 * A `null` section is published rather than omitted, so an outlet on a page
 * rendered at its own URL with no `routes.default` sees the absence instead of
 * whatever a previous render left in scope.
 *
 * `frameId` is the route a navigating `@block/tabs` strip marks
 * against. A host that resolves before it renders passes the section's id (or
 * the page's, with no section); the app passes the path its router holds until
 * that path's own resolution lands, so a strip marks on the click.
 */
export function routeRenderExtend(options: {
  section: Pick<RouteSectionLevel, 'key' | 'frameId'> | null;
  frameId: string | null;
}): ContextExtend {
  const { section, frameId } = options;
  const entry: RouteDescentEntry | null =
    section === null ? null : { frameId: section.frameId, section: section.key };
  return {
    [ROUTE_DESCENT_CONTEXT_KEY]: expr('@expr/literal', entry),
    [FRAME_ID_CONTEXT_KEY]: expr('@expr/literal', frameId),
  };
}
