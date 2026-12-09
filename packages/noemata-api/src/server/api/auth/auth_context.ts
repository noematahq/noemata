import type { IncomingMessage, ServerResponse } from 'node:http';
import type {
  FastifyBaseLogger,
  FastifyInstance,
  FastifyPluginCallback,
  FastifyPluginOptions,
  RawServerDefault,
} from 'fastify';
import type { APISpec } from '@noemata/specs/api/api.ts';
import type { DBConnection } from '@noemata/client/types.ts';
import type { TypeProvider } from '@noemata/noemata-api/fastify/fastify_type_provider.ts';
import type { FastifyAPI } from '@noemata/noemata-api/fastify/types.ts';
import type { ExtendTypeProviderWithRequestContext } from '@noemata/noemata-api/fastify/fastify_request_context_plugin.ts';
import type { APIContext } from '../context/api_context.ts';
import type { SessionContext } from '../session/create_session_context_plugin.ts';

declare module 'fastify' {
  interface FastifyContextConfig {
    /**
     * Set when a route answers only from statements that run with the
     * request's credentials under `run_as: user`. ClickHouse checks a Basic
     * header on the first statement, so the server skips its separate check.
     * Other routes are checked before their handlers run (see
     * `authenticateRequest`).
     */
    databaseChecksCredentials?: true;
  }
}

export interface AuthenticatedAPIContext {
  /** The user of the request. Drafts and publications are recorded under its username. */
  user: { username: string };
  /**
   * Checks the database credentials that the request supplied. Resolves
   * without a check when the request supplied none, as a request without a
   * login does, and a session that holds no password. Rejects as
   * `validateAuth` does.
   */
  validateCredentials(): Promise<void>;
  /**
   * Whether the request's statements run with the request's credentials or
   * as the instance identity. The `run_as` of the request's authentication
   * method selects it, and a request without a login runs as the instance.
   */
  runAs: 'user' | 'instance';
  client: {
    /**
     * Runs the request's queries and file store statements. It connects as
     * the user or as the instance identity, as `runAs` says.
     */
    asCurrentUser: DBConnection;
  };
}

export type AuthenticatedTypeProvider = ExtendTypeProviderWithRequestContext<
  TypeProvider,
  SessionContext & APIContext & AuthenticatedAPIContext
>;

export type FastifyInstanceWithAuthentication = FastifyInstance<
  RawServerDefault,
  IncomingMessage,
  ServerResponse<IncomingMessage>,
  FastifyBaseLogger,
  AuthenticatedTypeProvider
>;

/**
 * A plugin registered into the authenticated subtree: its encapsulated scope
 * inherits the authenticated request context, and anything it configures
 * (content-type parsers, hooks) applies to its own routes only.
 */
export type AuthenticatedPlugin = FastifyPluginCallback<
  FastifyPluginOptions,
  RawServerDefault,
  AuthenticatedTypeProvider,
  FastifyBaseLogger
>;

export type FastifyInstanceWithoutAuthentication = FastifyInstance<
  RawServerDefault,
  IncomingMessage,
  ServerResponse<IncomingMessage>,
  FastifyBaseLogger,
  ExtendTypeProviderWithRequestContext<TypeProvider, SessionContext & APIContext>
>;

export type AuthenticatedAPI = FastifyAPI<
  APISpec,
  SessionContext & APIContext & AuthenticatedAPIContext
>;

export type UnauthenticatedAPI = FastifyAPI<APISpec, SessionContext & APIContext>;
