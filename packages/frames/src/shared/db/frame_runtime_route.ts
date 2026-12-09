import { inheritedHostId } from '../store/route_segment.ts';

/**
 * The route a frame runtime serves. The fields follow the identity model in
 * `packages/dev-docs/content/frames/param-resolution.md` (Identity).
 */
export interface FrameRuntimeRoute {
  /** Route, e.g. `services/{ServiceName}`. */
  routeId: string;
  /** Frame id, segment-encoded, e.g. `services/checkout`. */
  frameId: string;
  /**
   * Route of the host: the route above `+` for an inherited route, `''` at
   * the workspace root, and {@link routeId} for every other route.
   */
  hostRouteId: string;
  /**
   * Frame id of the host, by the rule of {@link hostRouteId}; the
   * view's `_host_frame_id`.
   */
  hostFrameId: string;
  /** Frame id of the view source, whose view the runtime's queries compile against. */
  viewSourceId: string;
}

/**
 * Adds the host route derived from the route. The host frame id
 * comes from the route's scope, which stops at the first unbound segment in a
 * shared scope.
 */
export function frameRuntimeRoute(
  route: Omit<FrameRuntimeRoute, 'hostRouteId'>,
): FrameRuntimeRoute {
  return { ...route, hostRouteId: inheritedHostId(route.routeId) };
}
