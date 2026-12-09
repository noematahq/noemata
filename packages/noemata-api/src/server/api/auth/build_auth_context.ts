import { resolveClickHouseClusterName } from '@noemata/specs/model/db/clickhouse_cluster.ts';
import { resolveClickHouseReadOnlyLevel } from '@noemata/specs/model/db/clickhouse_query_settings.ts';
import { AGENT_PROVIDERS } from '@noemata/specs/model/agent/agent_provider.ts';
import type {
  AgentContext,
  AuthContextResponse,
  WorkingDirectoryContext,
} from '@noemata/specs/api/internal/auth/context.ts';
import { draftsOnDisk } from '@noemata/app-config/config/app/fs_config.ts';
import type { SingleTenantAppConfig } from '@noemata/app-config/config/app/single_tenant_config.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { APIRequestFileLayerFactory } from '@noemata/deployment/storage/server_file_storage.ts';
import { agentTurnAdapters } from '../agent/agent_turn_adapters.ts';
import { resolveEnabledAgent } from '../agent/resolve_enabled_agent.ts';
import type { APIContext } from '../context/api_context.ts';
import { fileCacheScope } from '../working_directory/file_cache_scope.ts';
import { describeLayers } from '../working_directory/file_layer_routes.ts';
import { apiRequestFileLayers } from '../working_directory/register_working_directory_routes.ts';
import type { AuthenticatedAPIContext } from './auth_context.ts';

/**
 * Builds the response of `/internal/auth/context`, which a page also contains
 * in its bootstrap data. The response contains the deployment settings that
 * the browser's engine applies, the user, the file layers of the user's
 * working directory with the head revision that the deployment layer serves,
 * and the agent and on-disk location when they apply.
 */
export async function buildAuthContext(
  context: APIContext & AuthenticatedAPIContext,
  fileLayers: APIRequestFileLayerFactory,
  signal: AbortSignal,
): Promise<AuthContextResponse> {
  const { config, projectDir, user } = context;
  const { type, value } = fromExternalVariant(config.db);
  // The browser's channel and engine apply the configured request timeout,
  // read-only level, cluster name, query settings and per-tab limit on
  // concurrent queries themselves, so `deployment` includes them.
  const deployment = {
    [type]: {
      database: config.deployment.name,
      ...(value.request_timeout !== undefined ? { request_timeout: value.request_timeout } : {}),
      readonly: resolveClickHouseReadOnlyLevel(value.readonly),
      cluster: resolveClickHouseClusterName(value.cluster),
      ...(value.query_settings ? { query_settings: value.query_settings } : {}),
      ...(value.max_client_connections !== undefined
        ? { max_client_connections: value.max_client_connections }
        : {}),
    },
  } as AuthContextResponse['deployment'];

  const layers = await apiRequestFileLayers(fileLayers, context, 'latest', signal);
  // The browser pins its first listing to this revision, so it does not read it again.
  const head = await layers.served(signal);

  return {
    authenticated: true,
    deployment,
    file_cache: { scope: fileCacheScope(context) },
    file_layers: describeLayers(layers, head),
    methods: { basic: context.security.authentication.sign_in !== undefined },
    user: { username: user.username },
    ...resolveAgentContext(config, projectDir),
    ...resolveWorkingDirectory(config, projectDir),
  };
}

/**
 * Returns an object with the `agent` field of the auth-context response, to
 * spread into the response. The field is present when
 * {@link resolveEnabledAgent} returns an agent, which is the same check that
 * the agent routes make. The field only controls whether the browser shows
 * the agent panel.
 */
function resolveAgentContext(
  config: SingleTenantAppConfig,
  projectDir: string,
): { agent?: AgentContext } {
  const providers = AGENT_PROVIDERS.flatMap(({ id }) => {
    const agent = resolveEnabledAgent(config, projectDir, id);
    return agent
      ? [
          {
            provider: id,
            default_model: agent.config.default_model,
            default_effort: agent.config.default_effort,
            capabilities: agentTurnAdapters[id].capabilities(agent),
          },
        ]
      : [];
  });
  return providers.length > 0 ? { agent: { providers } } : {};
}

/**
 * Returns an object with the `working_directory` field of the auth-context
 * response, to spread into the response. The field contains the project
 * directory when the draft is on disk. It is left out when the draft is in the
 * file store, and the browser then does not resolve workspace paths to disk.
 */
function resolveWorkingDirectory(
  config: SingleTenantAppConfig,
  projectDir: string,
): {
  working_directory?: WorkingDirectoryContext;
} {
  if (!draftsOnDisk(config.fs)) {
    return {};
  }
  return { working_directory: { absolute_path: projectDir } };
}
