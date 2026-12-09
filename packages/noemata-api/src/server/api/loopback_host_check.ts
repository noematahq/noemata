import type { IncomingHttpHeaders } from 'node:http';
import type { FastifyInstance } from 'fastify';
import { isLoopbackOnlyServer } from '@noemata/app-config/config/api/server_config.ts';
import type { AppConfig } from '@noemata/app-config/config/app/app_config.ts';
import { isLoopbackHost } from '@noemata/std/loopback_host.ts';
import { ForbiddenError } from '@noemata/tinyschema/oats';
import { sendResponseError } from './send_response_error.ts';

/** Whether the request check applies to this single-tenant loopback server. */
export function requiresLoopbackHost(config: Pick<AppConfig, 'api' | 'multi_tenancy'>): boolean {
  return !config.multi_tenancy.enabled && isLoopbackOnlyServer(config.api.server);
}

/**
 * Whether the request's Host is a loopback name and its Origin, if present, is
 * also a loopback name. Reads raw headers because `trustProxy` makes
 * `request.host` prefer `X-Forwarded-Host`.
 */
export function isLoopbackRequest(headers: IncomingHttpHeaders): boolean {
  // HTTP/2 requests carry the authority in `:authority` instead of `Host`.
  const authority = headers.host ?? headers[':authority'];
  if (typeof authority !== 'string' || !isLoopbackURLHost(`http://${authority}`)) {
    return false;
  }
  const { origin } = headers;
  return origin === undefined || isLoopbackURLHost(origin);
}

/** Whether `url` parses and names a loopback host. */
function isLoopbackURLHost(url: string): boolean {
  if (!URL.canParse(url)) {
    return false;
  }
  return isLoopbackHost(new URL(url).hostname);
}

/** Registers an `onRequest` hook that returns 403 for rejected loopback requests. */
export function registerLoopbackHostCheck(
  root: FastifyInstance,
  config: Pick<AppConfig, 'api' | 'multi_tenancy'>,
): void {
  if (!requiresLoopbackHost(config)) {
    return;
  }
  root.addHook('onRequest', async (request, reply) => {
    if (isLoopbackRequest(request.headers)) {
      return;
    }
    sendResponseError(
      reply,
      new ForbiddenError(
        'The server listens on a loopback address and only accepts requests addressed to localhost, 127.0.0.1 or [::1].',
      ),
    );
    return reply;
  });
}
