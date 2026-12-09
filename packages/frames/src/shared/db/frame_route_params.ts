/**
 * Path params bound from a frame's route, keyed by param name (e.g.
 * `{ ServiceName: 'checkout' }`). These are the params declared by the matched
 * frame chain, already validated and resolved by {@link FrameStore.resolveView}.
 *
 * Path params scope the view. Query-only params seed page context but do not
 * add view filters. `ViewScope` also stores each param's column and the
 * route's `scope.where` filters.
 */
export type FrameRouteParams = Record<string, string>;
