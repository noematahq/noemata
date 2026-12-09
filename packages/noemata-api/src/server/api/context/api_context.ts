import type { SingleTenantAppConfig } from '@noemata/app-config/config/app/single_tenant_config.ts';
import type { Logger } from '@noemata/telemetry/logger';
import type { DeploymentSecurity } from '@noemata/deployment/auth/deployment_security.ts';
import type { DBChannel, DBChannels } from '@noemata/client/types.ts';
import type { WithRequestContextPlugin } from '@noemata/noemata-api/fastify/fastify_request_context_plugin.ts';
import type { SecretEnvironment } from '@noemata/secrets/server/secret_environment.ts';
import type { AgentSessions } from '../agent/agent_sessions.ts';

export interface APIContext {
  logger: Logger;
  config: SingleTenantAppConfig;
  /** The security settings of `config`, resolved once per config. */
  security: DeploymentSecurity;
  /** The server's project directory, which contains the draft when the draft is on disk. */
  projectDir: string;
  tenantId: string;
  namespaceId: string;
  channel: DBChannel;
  /** Aborts when the client disconnects before the response has ended. */
  signal: AbortSignal;
  /** The agent panel's turns. The same instance on every request. */
  agentSessions: AgentSessions;
  /** The environment secret values, or `null` when the server does not allow environment secrets. */
  secretEnvironment: SecretEnvironment | null;
}

export interface APIContextPluginOptions {
  logger: Logger;
  projectDir: string;
  getTenantConfig: (tenantId: string) => Promise<SingleTenantAppConfig>;
  channels: DBChannels;
  agentSessions: AgentSessions;
  secretEnvironment: SecretEnvironment | null;
}

export type APIContextPlugin = WithRequestContextPlugin<APIContext>;
