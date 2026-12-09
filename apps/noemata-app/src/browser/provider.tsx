import { createRouter, RouterProvider } from '@tanstack/react-router';
import { useEffect, useMemo } from 'react';
import { BrowserLoggerProvider } from '@noemata/telemetry/browser';
import { ChakraUIProvider } from './ui/provider.tsx';
import { Toaster } from './ui/toaster.tsx';
import { ClientProvider } from './client/client_provider.tsx';
import type { HTTPClient } from './client/http_client.ts';
import { HTTPClientProvider } from './client/http_client_provider.tsx';
import { useClient } from './client/use_client.ts';
import { useHTTPClient } from './client/use_http_client.ts';
import { createAuth } from './auth/create_auth.ts';
import { signOutOnUnauthorized } from './auth/sign_out_on_unauthorized.ts';
import { readBootstrapData } from './bootstrap/read_bootstrap_data.ts';
import { LoggerProvider } from './logger/logger_provider.tsx';
import { instrumentRouter } from './routes/instrument_router.ts';
import { routeTree } from './routes/route_tree.ts';

export function Provider({ http }: { http: HTTPClient }) {
  const logger = useMemo(() => new BrowserLoggerProvider().get(), []);

  return (
    <ChakraUIProvider>
      <LoggerProvider logger={logger}>
        <HTTPClientProvider http={http}>
          <ClientProvider>
            <AppRouter />
          </ClientProvider>
        </HTTPClientProvider>
      </LoggerProvider>
      <Toaster />
    </ChakraUIProvider>
  );
}

/** Route context shared by the app. It provides the API client and authentication; HTTP 401 responses sign the user out. */
function AppRouter() {
  const http = useHTTPClient();
  const client = useClient();
  const routerContext = useMemo(() => {
    return {
      client,
      auth: createAuth({
        client,
        served: readBootstrapData().auth_context ?? null,
      }),
    };
  }, [client]);

  const router = useMemo(
    () =>
      createRouter({
        routeTree,
        context: routerContext,
      }),
    [routerContext],
  );

  useEffect(() => instrumentRouter(router), [router]);

  useEffect(
    () =>
      signOutOnUnauthorized({
        subscribe: (listener) => http.onUnauthorized(listener),
        auth: routerContext.auth,
        onSignInPage: () => router.state.location.pathname === '/login',
        openSignIn: () => router.navigate({ to: '/login' }),
      }),
    [http, routerContext, router],
  );

  return <RouterProvider router={router} context={routerContext} />;
}
