import { useLocation } from '@tanstack/react-router';

const ROUTE_PREFIX = '/@frames/';

/**
 * The route path a pathname addresses, or `null` when it addresses no frame.
 *
 * Taken from the pathname rather than the router's splat because the router
 * decodes the whole splat before a route sees it, which would destroy the
 * segment boundaries of a param value containing a slash. The store owns the
 * per-segment decode from here.
 */
export function routePathOf(pathname: string): string | null {
  if (!pathname.startsWith(ROUTE_PREFIX)) {
    return null;
  }
  const routePath = pathname.slice(ROUTE_PREFIX.length);
  return routePath === '' ? null : routePath;
}

/** The route path of the current location; see {@link routePathOf}. */
export function useCurrentRoutePath(): string | null {
  return routePathOf(useLocation().pathname);
}
