import { ensureError } from '@noemata/std/error.ts';
import { ForbiddenError, UnauthorizedError } from '@noemata/tinyschema/oats';
import type { APIRequestFileLayerFactory } from '@noemata/deployment/storage/server_file_storage.ts';
import type { BootstrapData } from '../../../shared/bootstrap/bootstrap_data.ts';
import type { PageBootstrap } from '../../bootstrap/page_bootstrap.ts';
import { sendPage } from '../../bootstrap/send_page.ts';
import type { AppShell } from '../app_shell_fallback.ts';
import type { FastifyInstanceWithoutAuthentication } from '../auth/auth_context.ts';
import { authenticateRequest } from '../auth/authenticate_request.ts';
import { buildAuthContext } from '../auth/build_auth_context.ts';

/**
 * The routes of the browser app's pages (see `routes/route_tree.ts`). The
 * server rewrites these paths to the tenant's routes, as it does for API
 * paths. The session, user and tenant of a page request are then resolved the
 * same way as for an API request.
 */
const PAGE_ROUTES = [
  '/',
  '/login',
  '/@frames',
  '/@frames/*',
  '/render/@frames',
  '/render/@frames/*',
];

/** Whether `pathname` is one of the app's pages. */
export function isPagePath(pathname: string): boolean {
  return PAGE_ROUTES.some((route) =>
    route.endsWith('/*') ? pathname.startsWith(route.slice(0, -1)) : pathname === route,
  );
}

/**
 * Serves the app's pages from the API scope, where the session and tenant are
 * resolved. When the request has a user (see `authenticateRequest`), the
 * page's bootstrap data contains the auth context of that user. A request
 * without a login has no user when `api.authentication` requires one, and
 * that page has no auth context. A context that cannot be built is also left
 * out. The browser fetches a missing context from the server, and opens
 * `/login` when that request fails.
 *
 * The shell is streamed while the context is built (see `sendPage`). A
 * compressor would hold back the shell until the page ends, so pages are sent
 * uncompressed.
 */
export function registerPageRoutes(
  instance: FastifyInstanceWithoutAuthentication,
  deps: {
    appShell: AppShell;
    pageBootstrap: PageBootstrap;
    fileLayers: APIRequestFileLayerFactory;
  },
): void {
  for (const route of PAGE_ROUTES) {
    // Links from another site can open these pages.
    const options = { compress: false, config: { acceptsCrossSiteRequests: true } } as const;
    instance.get(route, options, async (request, reply) => {
      const bootstrap = (async (): Promise<BootstrapData> => {
        // Rejected credentials or a failed credential check produce a page
        // without an auth context. Log failures other than rejection.
        const authenticated = await authenticateRequest(request.context, request.raw, {
          databaseChecksCredentials: false,
        }).catch((error: unknown) => {
          if (!(error instanceof UnauthorizedError) && !(error instanceof ForbiddenError)) {
            request.context.logger.warn(
              ensureError(error),
              'The credentials of the page request could not be checked',
            );
          }
          return null;
        });
        if (authenticated === null) {
          return deps.pageBootstrap(request.raw, null);
        }
        const context = await buildAuthContext(
          { ...request.context, ...authenticated },
          deps.fileLayers,
          request.context.signal,
        ).catch((error: unknown) => {
          request.context.logger.warn(
            ensureError(error),
            'The auth context of the page could not be built',
          );
          return null;
        });
        return deps.pageBootstrap(request.raw, context);
      })();
      return sendPage(reply, await deps.appShell(request.url), bootstrap);
    });
  }
}
