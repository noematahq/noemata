import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { createContext, useContext, useMemo, type ReactNode } from 'react';

/**
 * The story's content, handed to the router's route component from outside
 * `RouterProvider`. Passing it through context rather than closing over it
 * keeps the router memoized on the pathname alone — a router rebuilt on every
 * render would remount the story continuously.
 */
const StoryContent = createContext<ReactNode>(null);

function RouteContent() {
  return <>{useContext(StoryContent)}</>;
}

/**
 * Render story or test content under a router sitting at `pathname`, for
 * components that read the live route — a nav row or link deciding whether it
 * is current.
 *
 * Memory history, so nothing touches the browser URL, and a single splat
 * route, so any pathname matches.
 */
export function StoryRouter({ pathname, children }: { pathname: string; children: ReactNode }) {
  const router = useMemo(() => {
    const rootRoute = createRootRoute();
    rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: '$', component: RouteContent }),
    ]);
    return createRouter({
      routeTree: rootRoute,
      history: createMemoryHistory({ initialEntries: [pathname] }),
    });
  }, [pathname]);

  return (
    <StoryContent.Provider value={children}>
      <RouterProvider router={router} />
    </StoryContent.Provider>
  );
}
