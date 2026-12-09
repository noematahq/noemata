import { useRouter } from '@tanstack/react-router';
import { useEffect } from 'react';
import { interceptedAnchor } from './intercepted_anchor.ts';

/**
 * Routes clicks on same-origin anchors through TanStack Router instead of a
 * full page navigation. The clicks {@link interceptedAnchor} excludes, such as
 * modified clicks, keep the browser's own behavior. Only links that resolve to
 * a known route are intercepted; unknown paths fall through to the browser.
 */
export function useLinkInterceptor() {
  const router = useRouter();

  useEffect(() => {
    function handleClick(event: MouseEvent) {
      const anchor = interceptedAnchor(event);
      if (anchor === null) {
        return;
      }

      const href = `${anchor.pathname}${anchor.search}${anchor.hash}`;
      const matchedRoutes = router.matchRoutes(href, {});
      const isKnownRoute = matchedRoutes.some((match) => match.routeId !== '__root__');

      if (!isKnownRoute) {
        return;
      }

      event.preventDefault();
      router.navigate({ href });
    }

    document.addEventListener('click', handleClick);

    return () => {
      document.removeEventListener('click', handleClick);
    };
  }, [router]);
}
