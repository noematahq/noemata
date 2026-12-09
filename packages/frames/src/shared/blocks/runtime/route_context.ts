import type { ContextKeyLike } from './context/context_key.ts';

/** The route section an `@block/outlet` still has to render. */
export interface RouteDescentEntry {
  /** Frame id of the section being rendered. */
  frameId: string;
  /**
   * The `routes.children` key for the section. The outlet uses this key to
   * render the section's content.
   */
  section: string;
}

/**
 * Context key for the route section an outlet should render. The render host
 * seeds the key when the route has a section; the outlet clears it for nested
 * renders so an embedded outlet does not repeat the same section. Without a
 * section, the outlet renders nothing.
 */
export const ROUTE_DESCENT_CONTEXT_KEY = '_route_descent';
/** @alias */
export const RouteDescentContext: ContextKeyLike<RouteDescentEntry | null> =
  ROUTE_DESCENT_CONTEXT_KEY;

/**
 * Context key for the frame ID being rendered: the section when one
 * is shown, otherwise the page or frame at the render root.
 *
 * A render host seeds the key with the router's current path. Navigating
 * `@block/tabs` strips use the value to mark the active route before route
 * resolution completes.
 *
 * Outside a route, such as in a notebook or story, tabs use the frame at the
 * render root.
 */
export const FRAME_ID_CONTEXT_KEY = '_frame_id';
/** @alias */
export const FrameIdContext: ContextKeyLike<string> = FRAME_ID_CONTEXT_KEY;
