import type { RouteFramesState } from '../use_route_frames.ts';
import { STORY_SERVICE_INSTANCES } from '../nav_story_data.ts';

/** Storybook mock: canned instances, resolved without touching a DB engine. */
export function useRouteFrames(routeId: string, enabled: boolean): RouteFramesState {
  if (!enabled) {
    return { instances: [], loading: false, failed: false };
  }
  const param = routeId.slice(routeId.lastIndexOf('{') + 1, routeId.lastIndexOf('}'));
  return {
    instances: STORY_SERVICE_INSTANCES.map((value) => ({ [param]: value })),
    loading: false,
    failed: false,
  };
}
