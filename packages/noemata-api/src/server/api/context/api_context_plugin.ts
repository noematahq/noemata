import { addSpanAttributes } from '@noemata/telemetry';
import {
  ATTR_HTTP_REQUEST_METHOD,
  ATTR_HTTP_RESPONSE_STATUS_CODE,
  ATTR_HTTP_ROUTE,
  ATTR_HTTP_SERVER_REQUEST_DURATION,
  ATTR_NOEMATA_NAMESPACE_ID,
  ATTR_NOEMATA_TENANT_ID,
} from '@noemata/telemetry/semconv';
import {
  resolveDeploymentSecurity,
  type DeploymentSecurity,
} from '@noemata/deployment/auth/deployment_security.ts';
import type { SingleTenantAppConfig } from '@noemata/app-config/config/app/single_tenant_config.ts';
import type { APIContextPlugin, APIContextPluginOptions } from './api_context.ts';
import { clientDisconnectSignal } from './client_disconnect_signal.ts';

export function createAPIContextPlugin({
  getTenantConfig,
  logger,
  channels,
  agentSessions,
  projectDir,
  secretEnvironment,
}: APIContextPluginOptions): APIContextPlugin {
  // A tenant's config is the same object on every request.
  const securityByConfig = new WeakMap<SingleTenantAppConfig, DeploymentSecurity>();
  const securityOf = (config: SingleTenantAppConfig) => {
    let security = securityByConfig.get(config);
    if (security === undefined) {
      security = resolveDeploymentSecurity(config);
      securityByConfig.set(config, security);
    }
    return security;
  };
  const plugin: APIContextPlugin = (instance) => {
    // This hook runs before the body is read and before authentication. A
    // client that disconnects during either still aborts the handler's work.
    instance.addHook('onRequest', (request, reply, done) => {
      request.context.signal = clientDisconnectSignal(request.raw, reply.raw);
      done();
    });

    instance.addHook('preHandler', async (request) => {
      const params = request.params as { tenantId: string; namespaceId: string };
      const tenantId = params.tenantId;
      const namespaceId = params.namespaceId;

      const config = await getTenantConfig(tenantId);

      request.context.config = config;
      request.context.security = securityOf(config);
      request.context.projectDir = projectDir;
      request.context.agentSessions = agentSessions;
      request.context.secretEnvironment = secretEnvironment;
      // Request-scoped child logger so every handler log carries the
      // tenant/namespace (and, via pino instrumentation, the trace id).
      request.context.logger = logger.child({
        [ATTR_NOEMATA_TENANT_ID]: tenantId,
        [ATTR_NOEMATA_NAMESPACE_ID]: namespaceId,
      });
      request.context.tenantId = tenantId;
      request.context.namespaceId = namespaceId;
      request.context.channel = await channels.for(config.db);

      addSpanAttributes({
        [ATTR_NOEMATA_TENANT_ID]: tenantId,
        [ATTR_NOEMATA_NAMESPACE_ID]: namespaceId,
        ...(request.routeOptions?.url ? { [ATTR_HTTP_ROUTE]: request.routeOptions.url } : {}),
      });
    });

    instance.addHook('onResponse', async (request, reply) => {
      const log = request.context.logger ?? logger;
      log.info(
        {
          [ATTR_HTTP_REQUEST_METHOD]: request.method,
          [ATTR_HTTP_ROUTE]: request.routeOptions?.url ?? request.url,
          [ATTR_HTTP_RESPONSE_STATUS_CODE]: reply.statusCode,
          [ATTR_HTTP_SERVER_REQUEST_DURATION]: reply.elapsedTime / 1000,
        },
        `${request.method} ${request.url} ${reply.statusCode}`,
      );
    });

    return instance;
  };
  return plugin;
}
