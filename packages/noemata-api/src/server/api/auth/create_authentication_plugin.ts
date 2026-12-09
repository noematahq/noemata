import { UnauthorizedError } from '@noemata/tinyschema/oats';
import type { WithRequestContextPlugin } from '@noemata/noemata-api/fastify/fastify_request_context_plugin.ts';
import type { SessionContext } from '../session/create_session_context_plugin.ts';
import type { APIContext } from '../context/api_context.ts';
import { sendResponseError } from '../send_response_error.ts';
import { toResponseError } from '../to_response_error.ts';
import type { AuthenticatedAPIContext } from './auth_context.ts';
import { authenticateRequest } from './authenticate_request.ts';

export type AuthenticationPlugin = WithRequestContextPlugin<
  AuthenticatedAPIContext,
  SessionContext & APIContext
>;

/**
 * Returns the plugin that authenticates each request. A request without a
 * user gets a `401`, and so does a request whose credentials the database
 * rejects when `authenticateRequest` checks them. For any other request, the
 * plugin sets the user and its database connection on the request context.
 */
export function createAuthenticationPlugin(): AuthenticationPlugin {
  const plugin: AuthenticationPlugin = (instance) => {
    return instance.addHook('preHandler', async (req, reply) => {
      let authenticated;
      try {
        authenticated = await authenticateRequest(req.context, req.raw, {
          databaseChecksCredentials: req.routeOptions.config.databaseChecksCredentials === true,
        });
      } catch (error) {
        return sendResponseError(reply, toResponseError(error));
      }
      if (!authenticated) {
        return sendResponseError(reply, new UnauthorizedError());
      }
      req.context.user = authenticated.user;
      req.context.validateCredentials = authenticated.validateCredentials;
      req.context.runAs = authenticated.runAs;
      req.context.client = authenticated.client;
    });
  };
  return plugin;
}
