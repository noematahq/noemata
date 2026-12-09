import { preview } from '@noemata/stories/.storybook/preview.ts';
import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { Box, Heading } from '@chakra-ui/react';
import { expect, userEvent, within } from 'storybook/test';
import type { Auth } from '../../auth/types.ts';
import { LoginPage } from './login_page.tsx';

const meta = preview.meta({
  title: 'Pages/LoginPage',
  component: LoginPage,
  parameters: { layout: 'fullscreen' },
});

/**
 * Builds an isolated memory router that renders {@link LoginPage} at `/login`
 * with the given `auth` in context, plus a trivial `/` route so the
 * post-login `navigate({ to: '/' })` resolves to a visible "Signed in" view.
 */
function makeRouter(auth: Auth) {
  const rootRoute = createRootRouteWithContext<{ auth: Auth }>()({});
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    component: () => (
      <Box minH="100dvh" display="flex" alignItems="center" justifyContent="center">
        <Heading size="lg">Signed in</Heading>
      </Box>
    ),
  });
  const loginRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/login',
    component: LoginPage,
  });
  rootRoute.addChildren([indexRoute, loginRoute]);
  return createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ['/login'] }),
    context: { auth },
  });
}

function makeAuth(login: Auth['login']): Auth {
  return {
    login,
    logout: async () => {},
    getContext: async () => {
      throw new Error('getContext is not implemented in stories');
    },
  };
}

const successRouter = makeRouter(
  makeAuth(async (username, password) => {
    // eslint-disable-next-line no-console
    console.log('login', { username, password });
  }),
);

const errorRouter = makeRouter(
  makeAuth(async () => {
    throw new Error('Invalid username or password.');
  }),
);

/** A login that never settles, so the form stays in its submitting state. */
const pendingRouter = makeRouter(makeAuth(() => new Promise<void>(() => {})));

async function submitCredentials(canvasElement: HTMLElement) {
  const canvas = within(canvasElement);
  await userEvent.type(canvas.getByPlaceholderText('admin'), 'admin');
  await userEvent.type(canvas.getByPlaceholderText('••••••••'), 'hunter2');
  await userEvent.click(canvas.getByRole('button', { name: /sign in/i }));
  return canvas;
}

export const Default = meta.story({
  name: 'Default',
  render: () => <RouterProvider router={successRouter} />,
});

export const WithError = meta.story({
  name: 'Error',
  render: () => <RouterProvider router={errorRouter} />,
  play: async ({ canvasElement }) => {
    const canvas = await submitCredentials(canvasElement);
    await expect(await canvas.findByRole('alert')).toHaveTextContent(
      'Invalid username or password.',
    );
  },
});

export const Loading = meta.story({
  name: 'Loading',
  render: () => <RouterProvider router={pendingRouter} />,
  play: async ({ canvasElement }) => {
    const canvas = await submitCredentials(canvasElement);
    await expect(await canvas.findByText('Signing in…')).toBeInTheDocument();
  },
});
