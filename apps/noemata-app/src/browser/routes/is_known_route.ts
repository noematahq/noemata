import type { AnyRouter } from '@tanstack/react-router';

/** Whether `href` matches an app route, which the router navigates to in place. */
export function isKnownRoute(router: AnyRouter, href: string): boolean {
  return router.matchRoutes(href, {}).some((match) => match.routeId !== '__root__');
}
