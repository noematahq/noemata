// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import { ChakraProvider, defaultSystem } from '@chakra-ui/react';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  redirect,
  RouterProvider,
  useNavigate,
} from '@tanstack/react-router';
import { useEffect } from 'react';
import { WorkspacePageOutlet } from './workspace_page_outlet.tsx';

afterEach(() => {
  cleanup();
});

/** Records a mount of the named page and returns how often it has mounted. */
type OnMount = (name: string) => number;

/** A page that reports its mounts and navigates to `to` once per mount. */
function Page({ name, to, onMount }: { name: string; to: string | null; onMount: OnMount }) {
  const navigate = useNavigate();
  useEffect(() => {
    const count = onMount(name);
    // Bounded, so a remounting outlet shows up as a count instead of a hang.
    if (to !== null && count <= 3) {
      void navigate({ to, replace: true });
    }
  }, [name, to, onMount, navigate]);
  return null;
}

/** Models a page navigation through a route with a delayed loader redirect. */
function renderWorkspace() {
  const mounts: Record<string, number> = {};
  const onMount: OnMount = (name) => {
    mounts[name] = (mounts[name] ?? 0) + 1;
    return mounts[name];
  };
  const root = createRootRoute();
  const workspace = createRoute({
    getParentRoute: () => root,
    path: '/workspace',
    component: WorkspacePageOutlet,
  });
  const home = createRoute({
    getParentRoute: () => root,
    path: '/home',
    loader: async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      throw redirect({ href: '/done' });
    },
  });
  const router = createRouter({
    routeTree: root.addChildren([
      workspace.addChildren([
        createRoute({
          getParentRoute: () => workspace,
          path: '/',
          component: () => <Page name="files" to="/home" onMount={onMount} />,
        }),
      ]),
      home,
      createRoute({
        getParentRoute: () => root,
        path: '/done',
        component: () => <Page name="done" to={null} onMount={onMount} />,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ['/workspace'] }),
  });
  render(
    <ChakraProvider value={defaultSystem}>
      <RouterProvider router={router} />
    </ChakraProvider>,
  );
  return { router, mounts };
}

describe('WorkspacePageOutlet', () => {
  it('keeps the page mounted while a navigation away from it loads', async () => {
    const { router, mounts } = renderWorkspace();
    await waitFor(() => expect(mounts.done).toBe(1));
    expect({ pathname: router.state.location.pathname, mounts }).toEqual({
      pathname: '/done',
      mounts: { files: 1, done: 1 },
    });
  });
});
