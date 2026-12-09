import type { FastifyError, FastifySchema, RouteGenericInterface } from 'fastify';
import type { APISpec } from '@noemata/specs/api/api.ts';
import { ContextSpec, CurrentUserSpec } from '@noemata/specs/api/api.ts';
import { createAPIFromSchema } from '@noemata/noemata-api/fastify/create_api_from_schema.ts';
import type { DiskUpdates } from '@noemata/deployment/storage/disk_updates.ts';
import type { APIRequestFileLayerFactory } from '@noemata/deployment/storage/server_file_storage.ts';
import type { WatcherPool } from '@noemata/deployment/watchers/watcher_pool.ts';
import { attributeCredentialRejection } from './auth/attribute_credential_rejection.ts';
import type {
  AuthenticatedAPI,
  AuthenticatedTypeProvider,
  FastifyInstanceWithAuthentication,
  FastifyInstanceWithoutAuthentication,
  UnauthenticatedAPI,
} from './auth/auth_context.ts';
import { buildAuthContext } from './auth/build_auth_context.ts';
import { registerAuthRoutes } from './auth/register_auth_routes.ts';

import { registerAgentRoutes } from './agent/register_agent_routes.ts';
import { registerCommandRoutes } from './commands/register_command_routes.ts';
import { createServerCommands } from './commands/server_commands.ts';
import { registerSecretRoutes } from './secrets/register_secret_routes.ts';
import { createClickHouseProxyPlugin } from './db/create_clickhouse_proxy_plugin.ts';
import {
  registerDeploymentRoutes,
  serverResourceChecks,
} from './deployment/register_deployment_routes.ts';
import { registerWorkingDirectoryRoutes } from './working_directory/register_working_directory_routes.ts';
import type { WorkspaceAnnouncements } from './working_directory/workspace_announcements.ts';

export function registerUnauthenticatedRoutes(instance: FastifyInstanceWithoutAuthentication) {
  const api: UnauthenticatedAPI = createAPIFromSchema<APISpec>()(instance);

  registerAuthRoutes(api);

  return instance;
}
export function registerAuthenticatedRoutes(
  instance: FastifyInstanceWithAuthentication,
  deps: {
    watcherPool: WatcherPool;
    fileLayers: APIRequestFileLayerFactory;
    announcements: WorkspaceAnnouncements;
    diskUpdates: DiskUpdates | null;
    lifetime: AbortSignal;
    closing: AbortSignal;
    agentReadsFilename: URL;
  },
) {
  // A route error passes to the root error handler as the error that
  // `attributeCredentialRejection` returns for it.
  instance.setErrorHandler<
    FastifyError,
    RouteGenericInterface,
    FastifySchema,
    AuthenticatedTypeProvider
  >(async (error, request) => {
    const { context } = request;
    throw await attributeCredentialRejection(error, {
      connectsAsInstanceIdentity: () => context.runAs === 'instance',
      validateRequestAuth: () => context.validateCredentials(),
    });
  });

  const api: AuthenticatedAPI = createAPIFromSchema<APISpec>()(instance);

  api
    .get(
      '/internal/auth/current_user',
      { spec: CurrentUserSpec.get },
      async (request, response) => {
        return response.reply(200).json({ user: { username: request.context.user.username } });
      },
    )
    .get(
      '/internal/auth/context',
      {
        spec: ContextSpec.get,
      },
      async (request, response) =>
        response
          .reply(200)
          .json(await buildAuthContext(request.context, deps.fileLayers, request.context.signal)),
    );

  // Its own scope, not `api`: the ClickHouse pass-through reads every body as
  // raw bytes, which must not leak into the rest of the API.
  instance.register(createClickHouseProxyPlugin());
  registerWorkingDirectoryRoutes(api, deps);
  registerDeploymentRoutes(api, deps);
  registerAgentRoutes(api, deps);
  registerCommandRoutes(api, {
    ...deps,
    commands: createServerCommands(),
    resourceChecks: serverResourceChecks,
  });
  registerSecretRoutes(api);

  return instance;
}
