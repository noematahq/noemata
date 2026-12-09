import fastifySecureSession from '@fastify/secure-session';
import fastifySession from '@fastify/session';
import type { SingleTenantAppConfig } from '@noemata/app-config/config/app/single_tenant_config.ts';
import type { AppConfig } from '@noemata/app-config/config/app/app_config.ts';
import { isServerSecure } from '@noemata/app-config/config/api/server_config.ts';
import { parseDuration } from '@noemata/std/duration.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { DBChannels } from '@noemata/client/types.ts';
import type { WithRequestContextPlugin } from '@noemata/noemata-api/fastify/fastify_request_context_plugin.ts';
import {
  NOEMATA_STATEFUL_SESSION_ID_COOKIE_NAME,
  NOEMATA_STATELESS_SESSION_ID_COOKIE_NAME,
} from '@noemata/specs/model/auth/session_constants.ts';
import { getContextFromRequest } from '../get_context_from_request.ts';
import type { ActiveSession } from './active_session.ts';
import { RequestActiveSession } from './request_active_session.ts';
import { SessionStore } from './session_store.ts';
import { formatClientSessionId, generateServerSideSessionId } from './session_id.ts';

export type SessionContext = { activeSession: ActiveSession };

export type SessionContextPlugin = WithRequestContextPlugin<SessionContext>;

export function createSessionContextPlugin({
  channels,
  config,
  getTenantConfig,
}: {
  channels: DBChannels;
  config: AppConfig;
  getTenantConfig: (tenantId: string) => Promise<SingleTenantAppConfig>;
}): SessionContextPlugin {
  const sessionPlugin: SessionContextPlugin = (instance) => {
    const sessionStore = new SessionStore({
      channels,
      config,
      getTenantConfig,
    });

    const lifetimeMs = parseDuration(config.api.session.lifetime);
    // Cookies expire in whole seconds.
    const lifetimeSeconds = Math.ceil(lifetimeMs / 1000);
    const cookieDefaults = {
      secure: isServerSecure(config.api.server),
      httpOnly: true,
      sameSite: 'lax' as const,
      path: '/',
    };

    const next = instance
      .register(fastifySecureSession, {
        sessionName: 'statelessSession',
        cookieName: NOEMATA_STATELESS_SESSION_ID_COOKIE_NAME,
        key: Buffer.from(config.encryption.server_key, 'hex'),
        // The stateless session's cookie takes `maxAge` in seconds, and the
        // plugin rejects a session older than `expiry`.
        expiry: lifetimeSeconds,
        cookie: { ...cookieDefaults, maxAge: lifetimeSeconds },
      })
      .register(fastifySession, {
        secret: config.encryption.server_key,
        store: sessionStore,
        cookieName: NOEMATA_STATEFUL_SESSION_ID_COOKIE_NAME,
        // The stored session's cookie takes `maxAge` in milliseconds.
        cookie: { ...cookieDefaults, maxAge: lifetimeSeconds * 1000 },
        saveUninitialized: false,
        // The default writes the session to the store and renews the cookie
        // on every response, which extends the session with each request.
        rolling: false,
        idGenerator(req) {
          if (!req) {
            throw new Error('Request object not available, unable to generate session ID');
          }

          const { tenantId } = getContextFromRequest({ req, config: config.api.server });

          return formatClientSessionId({
            tenantId,
            serverSessionId: generateServerSideSessionId(),
          });
        },
      })
      .addHook('preHandler', (req, _reply, done) => {
        req.context.activeSession = new RequestActiveSession(req, {
          stateless: fromExternalVariant(config.api.session.storage).type === 'client',
          store: sessionStore,
          lifetimeMs,
        });

        done();
      });

    return next;
  };

  return sessionPlugin;
}
