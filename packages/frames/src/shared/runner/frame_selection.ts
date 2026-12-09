import { UnknownFrameSelectionError } from './frame_selection_errors.ts';

/** One route a run will render, and whether it renders its default state. */
export interface SelectedRoute {
  routeId: string;
  /** Whether it renders its default (sampled) state alongside any cases. */
  rendersDefault: boolean;
}

export interface ResolveFrameSelectionOptions {
  /** Every routable id the run could render, in the order it will render them. */
  routeIds: readonly string[];
  /** Ids named by `--route`. Each renders its default state. */
  routes: readonly string[];
  /** Ids a `--case` names. Each renders its cases and not its default. */
  caseRoutes: readonly string[];
}

/**
 * The routes a run renders, in `routeIds` order.
 *
 * Naming no route and no case renders every routable target. Naming either
 * restricts the run to the union of the two: a `--route` id renders that
 * route's default state, and an id carrying cases renders those cases. An id
 * named both ways renders its default and its cases.
 *
 * A case-only selection skips the default deliberately: the case states which
 * state to render under, so also rendering the sampled default would double the
 * work on the one route the caller asked about.
 *
 * @throws UnknownFrameSelectionError when a named id matches no routable target
 * — a mistyped id must not render nothing and read as a clean pass.
 */
export function resolveFrameSelection(
  options: ResolveFrameSelectionOptions,
): readonly SelectedRoute[] {
  const { routeIds, routes, caseRoutes } = options;

  const routable = new Set(routeIds);
  const unknown = [...new Set([...routes, ...caseRoutes])].filter((id) => !routable.has(id)).sort();
  if (unknown.length > 0) {
    throw new UnknownFrameSelectionError(unknown);
  }

  const named = new Set(routes);
  const selected = new Set([...routes, ...caseRoutes]);
  const everything = selected.size === 0;
  return routeIds
    .filter((routeId) => everything || selected.has(routeId))
    .map((routeId) => ({ routeId, rendersDefault: everything || named.has(routeId) }));
}
