import Fastify, { type FastifyServerFactory, type FastifyServerOptions } from 'fastify';
import { AGENT_PROVIDERS } from '@noemata/specs/model/agent/agent_provider.ts';
import type { DeploymentRuntime } from '@noemata/deployment/deployment_runtime.ts';
import { NotFoundError } from '@noemata/tinyschema/oats';
import { ensureError } from '@noemata/std/error.ts';

import {
  recordHttpServerRoute,
  recordServerError,
  type ServerLogger,
} from '@noemata/telemetry/server';
import { resolveOTLPUpstream } from '@noemata/deployment/telemetry/resolve_otlp_upstream.ts';
import { resolveTenantConfig } from '@noemata/deployment/config/resolve_tenant_config.ts';
import { checkoutPaths } from '@noemata/cwd/host/checkout_layer';
import { TRACKED_PATHS_FILE } from '@noemata/cwd/host/tracked_paths';
import type { AgentSessionServiceSlot } from '@noemata/frames/shared/effects/agent_session_service.ts';
import { FastifyRequestContextPlugin } from '../fastify/fastify_request_context_plugin.ts';
import { createPageBootstrap } from '../bootstrap/page_bootstrap.ts';
import { sendPage } from '../bootstrap/send_page.ts';
import { createOTLPProxyPlugin } from '../otlp/register_otlp_routes.ts';
import { registerCompression } from '../register_compression.ts';
import { WorkspaceAnnouncements } from './working_directory/workspace_announcements.ts';
import { API_SERVER_BODY_LIMIT_BYTES } from './api_body_limit.ts';
import {
  createTracingHTTP2ServerFactory,
  type HTTP2ServerOptions,
} from './create_tracing_http2_server_factory.ts';
import { createAuthenticationPlugin } from './auth/create_authentication_plugin.ts';
import { createAPIContextPlugin } from './context/api_context_plugin.ts';
import { getContextFromRequest } from './get_context_from_request.ts';
import { isPagePath, registerPageRoutes } from './pages/register_page_routes.ts';
import { registerAuthenticatedRoutes, registerUnauthenticatedRoutes } from './register_routes.ts';
import {
  claudeConfigDir as defaultClaudeConfigDir,
  interactiveClaudeSessionIds,
} from './agent/claude_code/claude_code_session_registry.ts';
import { createSessionContextPlugin } from './session/create_session_context_plugin.ts';
import { checkSessionStorageAtStartup } from './session/session_storage_check.ts';
import { AgentSessions } from './agent/agent_sessions.ts';
import { createAgentSessionEffectService } from './agent/agent_session_effect_service.ts';
import { resolveEnabledAgent } from './agent/resolve_enabled_agent.ts';
import { shouldServeAppShell, type AppShell } from './app_shell_fallback.ts';
import { sendResponseError } from './send_response_error.ts';
import { createAPIErrorHandler } from './api_error_handler.ts';
import { registerCrossSiteRequestCheck } from './cross_site_request_check.ts';
import { registerLoopbackHostCheck } from './loopback_host_check.ts';

const API_PATH_PREFIX = '/t/:tenantId/n/:namespaceId';

/** Whether a request URL is an API path. The server rewrites API paths to the tenant's routes. */
function isAPIPath(url: string): boolean {
  return url.startsWith('/api') || url.startsWith('/internal');
}

/** Constructs the HTTP API over shared deployment resources. The caller owns listening and deployment shutdown. */
export async function createAPIServer({
  logger,
  deployment,
  http2,
  appShell,
  agentReadsFilename,
  agentSessionService,
  claudeConfigDir = defaultClaudeConfigDir(),
}: {
  logger: ServerLogger;
  deployment: DeploymentRuntime;
  /** Enables HTTP/2 over TLS, with HTTP/1.1 fallback. */
  http2?: HTTP2ServerOptions;
  /** The app's page shell, or null for an API that serves no browser pages. */
  appShell: AppShell | null;
  /** The entry script of the process that reads the agent's models and stored sessions. */
  agentReadsFilename: URL;
  /**
   * Receives the service that starts the sessions of `@expr/agent_session`
   * steps after startup. The service remains available while the scheduler
   * drains workflow runs during shutdown.
   */
  agentSessionService: AgentSessionServiceSlot;
  /**
   * Claude Code's configuration directory, which holds its live-session
   * registry. Defaults to `CLAUDE_CONFIG_DIR`, or `~/.claude`.
   */
  claudeConfigDir?: string;
}) {
  const { config, tenant, projectDir, channels, watcherPool, fileLayers } = deployment;
  // Resolved once, eagerly, so an ambiguous collector config fails the boot
  // rather than surfacing later as browser telemetry quietly going nowhere.
  const otlpUpstream = resolveOTLPUpstream(config.telemetry);
  // Built once at boot, so a browser pool config that no tab can run with stops the boot.
  const pageBootstrap =
    appShell === null
      ? null
      : createPageBootstrap(config, { otlpProxyEnabled: otlpUpstream !== null });
  const getTenantConfig = (tenantId: string) => resolveTenantConfig(config, tenantId);
  const agentSessions = new AgentSessions({
    projectDir,
    logger: logger.child('agent'),
    agents: AGENT_PROVIDERS.flatMap(({ id }) => resolveEnabledAgent(tenant, projectDir, id) ?? []),
    workerFilename: agentReadsFilename,
    draftPaths: async (signal) => checkoutPaths(await fileLayers.diskDraft(), signal),
    // Codex threads have no live registry.
    heldSessionIds: (provider) =>
      provider === 'claude_code'
        ? interactiveClaudeSessionIds(claudeConfigDir)
        : Promise.resolve(new Set()),
  });

  const requestLogger = logger.child('request');

  // HTTP/2 requires TLS in browsers, so `http2` implies TLS. Rather than let
  // Fastify build the server from `https`, we supply a `serverFactory` that
  // creates the HTTP/2 server and opens an inbound SERVER span per request —
  // `@opentelemetry/instrumentation-http` only patches `http`/`https`, so over
  // HTTP/2 it never sees inbound requests (see createTracingHTTP2ServerFactory).
  // `http2`/`serverFactory` switch the underlying server (and its Fastify
  // generics), but every method this module uses is identical across both, so
  // the options stay typed as the default `FastifyServerOptions` to keep a
  // single instance type rather than an unusable union; the factory is cast to
  // match (Fastify hands it an HTTP/2 handler at runtime because `http2: true`).
  const options: FastifyServerOptions = {
    trustProxy: true,
    bodyLimit: API_SERVER_BODY_LIMIT_BYTES,
    // A child of the server's own pino instance, so no second `pino-pretty`
    // worker starts (see `LogFormat` for what one costs). Child bindings merge
    // into pino's default base rather than replacing it, so request records
    // carry `pid` and `hostname` like every other line.
    loggerInstance: logger.pinoLogger.child(
      { 'noemata.logger.name': 'request' },
      { level: 'warn' },
    ),
    // API paths and page paths are rewritten to the tenant's routes. The
    // session, user and tenant of a page request are then resolved the same
    // way as for the API requests of that page.
    rewriteUrl: (req) => {
      const url = req.url || '/';
      if (isAPIPath(url) || (appShell !== null && isPagePath(url.split('?')[0] ?? '/'))) {
        const { path } = getContextFromRequest({ req, config: config.api.server });
        return path;
      }
      return url;
    },
    ...(http2
      ? {
          http2: true,
          serverFactory: createTracingHTTP2ServerFactory(http2) as unknown as FastifyServerFactory,
        }
      : {}),
  };
  // This throws on an invalid TLS key or certificate. It runs before any service starts.
  const root = Fastify(options);
  // Initialize `request.context` before hooks can answer requests. Fastify
  // still runs `onResponse` hooks after an `onRequest` hook answers.
  await root.register(FastifyRequestContextPlugin);
  registerLoopbackHostCheck(root, config);
  registerCrossSiteRequestCheck(root);

  // Awaited before any route: the compression plugin hooks `onRoute`, so it
  // only sees routes registered after it has actually booted.
  await registerCompression(root, config.api.server);

  // Over HTTP/2 the inbound SERVER span is opened in the serverFactory, before
  // routing (`@opentelemetry/instrumentation-http` doesn't see HTTP/2). Enrich
  // it from Fastify's lifecycle: the matched route (so traces group by endpoint
  // like `POST /t/:tenantId/...` instead of bare method) and the type of any
  // error raised while handling. Added before route registration so the hooks
  // apply to every route.
  if (http2) {
    root.addHook('onRequest', (request, _reply, done) => {
      const route = request.routeOptions?.url;
      if (route) {
        recordHttpServerRoute(request.method, route);
      }
      done();
    });
    root.addHook('onError', (_request, _reply, error, done) => {
      recordServerError(error);
      done();
    });
  }

  const lifetime = new AbortController();
  const announcements = new WorkspaceAnnouncements();
  root.addHook('onClose', async () => {
    lifetime.abort();
    // The scheduler drains its runs while the API closes. The session service stays
    // provided: after `close`, it queues prompts for the next server start.
    await agentSessions.close();
  });
  try {
    await deployment.start();
    // The served revision moved with the checkout, so every browser lists again and pins it.
    const unsubscribe = deployment.diskUpdates?.onUpdated(() =>
      announcements.announce([TRACKED_PATHS_FILE], 'everyone'),
    );
    if (unsubscribe !== undefined) {
      lifetime.signal.addEventListener('abort', unsubscribe, { once: true });
    }
    agentSessions.restore();
    await checkSessionStorageAtStartup({ config: tenant, channels });
    agentSessionService.provide(
      createAgentSessionEffectService({
        sessions: agentSessions,
        enabledAgent: (provider) => resolveEnabledAgent(tenant, projectDir, provider),
      }),
    );
  } catch (error) {
    lifetime.abort();
    await root.close().catch((closeError: unknown) => {
      logger.warn(ensureError(closeError), 'The API could not close after startup failed');
    });
    throw error;
  }
  // Ends the change streams, which would otherwise keep the HTTP server from closing.
  const closing = new AbortController();
  root.addHook('preClose', async () => {
    closing.abort();
  });

  root
    .setNotFoundHandler((request, reply) => {
      requestLogger.debug(`Not found: ${request.method} ${request.url}`);
      if (reply.sent) {
        return;
      }
      return sendResponseError(reply, new NotFoundError());
    })
    .setErrorHandler(createAPIErrorHandler(requestLogger))
    .register(
      (instance) => {
        return instance
          .withRequestContext(createSessionContextPlugin({ config, channels, getTenantConfig }))
          .withRequestContext(
            createAPIContextPlugin({
              getTenantConfig,
              channels,
              logger,
              agentSessions,
              projectDir,
              secretEnvironment: deployment.secretEnvironment,
            }),
          )
          .withRequestContext((base) => {
            if (appShell !== null && pageBootstrap !== null) {
              registerPageRoutes(base, { appShell, pageBootstrap, fileLayers });
            }
            return registerUnauthenticatedRoutes(base);
          })
          .registerWithRequestContext((base) => {
            const authenticated = base.withRequestContext(createAuthenticationPlugin());
            return registerAuthenticatedRoutes(authenticated, {
              watcherPool,
              fileLayers,
              announcements,
              diskUpdates: deployment.diskUpdates,
              lifetime: lifetime.signal,
              closing: closing.signal,
              agentReadsFilename,
            });
          });
      },
      { prefix: API_PATH_PREFIX },
    )
    .register(createOTLPProxyPlugin({ upstream: otlpUpstream }), {
      prefix: API_PATH_PREFIX,
    })
    // Any other path without an extension gets a page without an auth
    // context, and the app shows its not-found page. A URL under the tenant
    // prefix is a rewritten API path that no route matched, and gets a 404.
    // The check uses the rewritten `req.url`, because the dev server's
    // middleware overwrites `originalUrl`.
    .get(
      '*',
      // A link from another site can open a page through this route.
      { compress: false, config: { acceptsCrossSiteRequests: true } },
      async (req, reply) => {
        const url = req.url ?? '/';
        const pathname = url.split('?')[0] ?? '/';
        if (
          appShell === null ||
          pageBootstrap === null ||
          pathname.startsWith('/t/') ||
          !shouldServeAppShell(pathname)
        ) {
          return reply.callNotFound();
        }
        return sendPage(reply, await appShell(url), Promise.resolve(pageBootstrap(req.raw, null)));
      },
    );

  return root;
}
