import { createRootRouteWithContext, createRoute, redirect } from '@tanstack/react-router';
import { LoginPage } from '../pages/login/login_page.tsx';
import { IndexPage } from '../pages/index/index_page.tsx';
import type { RouterContext } from './router_context.ts';

const rootRoute = createRootRouteWithContext<RouterContext>()({});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  component: LoginPage,
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'index',
  component: IndexPage,
  async loader({ context }) {
    const auth = context.auth;

    const authContext = await auth.getContext().catch((_error) => {
      return undefined;
    });

    if (!authContext?.user) {
      throw redirect({
        href: '/login',
      });
    }

    return authContext;
  },
});

const homeRoute = createRoute({
  getParentRoute: () => indexRoute,
  path: '/',
  // The frames root is the landing page; `/` always redirects there. The
  // parent `indexRoute` loader (auth) runs first, so an unauthenticated user
  // still lands on `/login` rather than bouncing through `/@frames`.
  loader: () => {
    throw redirect({ href: '/@frames' });
  },
});

const frameDetailRoute = createRoute({
  getParentRoute: () => indexRoute,
  path: '/@frames/$',
}).lazy(() =>
  import('../pages/frame_detail/frame_detail_route.ts').then((m) => m.FrameDetailPageRoute),
);

/** The workspace layout around the Publish page and the files redirect. */
const workspaceRoute = createRoute({
  getParentRoute: () => indexRoute,
  path: '/workspace',
}).lazy(() => import('../pages/workspace/workspace_route.ts').then((m) => m.WorkspaceLayoutRoute));

/** Opens a linked file, or the file browser, in the editor panel and moves to the home page. */
const workspaceFilesRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: '/',
}).lazy(() => import('../pages/workspace/workspace_route.ts').then((m) => m.FilesRedirectRoute));

const workspacePublishRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: '/publish',
}).lazy(() => import('../pages/workspace/publish_route.ts').then((m) => m.PublishPageRoute));

/**
 * The chrome-less capture surface (`noemata screenshot`). A sibling of
 * `indexRoute` rather than a child, because that route's component *is* the
 * chrome — so it repeats the auth gate instead of inheriting it, and mounts the
 * shared providers itself.
 */
const renderRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/render/@frames/$',
  async loader({ context }) {
    const authContext = await context.auth.getContext().catch(() => undefined);
    if (!authContext?.user) {
      throw redirect({ href: '/login' });
    }
    return authContext;
  },
}).lazy(() => import('../pages/render/render_route.ts').then((m) => m.RenderPageRoute));

const routeTree = rootRoute.addChildren([
  loginRoute,
  renderRoute,
  indexRoute.addChildren([
    homeRoute,
    frameDetailRoute,
    workspaceRoute.addChildren([workspaceFilesRoute, workspacePublishRoute]),
  ]),
]);

export { routeTree };
