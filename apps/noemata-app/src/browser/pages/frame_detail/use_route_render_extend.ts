import { useMemo } from 'react';
import type { ContextExtend } from '@noemata/frames-schema/blocks/nodes/blocks/context/context_extend_schema.ts';
import { routeRenderExtend } from '@noemata/frames/shared/blocks/nodes/route_render_extend.ts';
import type { RouteSectionLevel } from '@noemata/frames/shared/store/frame_store.ts';

/**
 * The context entries a render publishes about its route, held stable across
 * re-resolutions of the same one.
 *
 * `frameId` is the route being shown, which a navigating `@block/tabs`
 * strip marks against. Callers pass the path their router holds until that
 * path's own resolution lands, so a strip moves its mark on the click rather
 * than when the route resolves ~400ms later.
 *
 * The store builds a fresh section object on every resolve, so the memo is
 * keyed on its ids instead. A new object would re-run `engine.render` on every
 * URL-state change — a timerange move, a filter — republishing the entries and
 * re-rendering the outlet beneath them. Those changes reconcile in place today
 * without touching the root.
 */
export function useRouteRenderExtend(options: {
  section: RouteSectionLevel | null;
  frameId: string | null;
}): ContextExtend {
  const { frameId } = options;
  const key = options.section?.key ?? null;
  const sectionInstanceId = options.section?.frameId ?? null;
  return useMemo(
    () =>
      routeRenderExtend({
        section:
          key !== null && sectionInstanceId !== null ? { key, frameId: sectionInstanceId } : null,
        frameId,
      }),
    [key, sectionInstanceId, frameId],
  );
}
