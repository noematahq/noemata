import type { IncomingHttpHeaders, IncomingMessage } from 'node:http';
import { url } from '@noemata/std/url.ts';
import type { ServerConfig } from '@noemata/app-config/config/api/server_config.ts';

export function getContextFromRequest({
  req,
  config,
}: {
  req: Pick<IncomingMessage, 'headers' | 'url'>;
  config: Pick<ServerConfig, 'hostname' | 'port'>;
}): {
  tenantId: string;
  namespaceId: string;
  path: string;
} {
  const fullUrl = new URL(req.url ?? '/', `http://${config.hostname}:${config.port}`);

  const { search, hash } = fullUrl;
  let pathname = fullUrl.pathname;

  if (!pathname.startsWith('/t/')) {
    const resolvedTenantId = resolveTenantId(req.headers, config.hostname);
    pathname = `/${url.join('t', resolvedTenantId, pathname)}`;
  }

  pathname = ensureNamespace(pathname);

  const segments = pathname.split('/');

  const tenantId = segments[2];
  const namespaceId = segments[4];

  return {
    path: `${pathname}${search}${hash}`,
    tenantId,
    namespaceId,
  };
}

function resolveTenantId(headers: IncomingHttpHeaders, fallbackHostname: string) {
  const hostHeader = headers.host;
  let tenantId = fallbackHostname;

  if (hostHeader) {
    try {
      tenantId = new URL(`http://${hostHeader}`).hostname;
    } catch {
      tenantId = hostHeader.split(':')[0] || fallbackHostname;
    }
  }

  if (tenantId === fallbackHostname) {
    return 'default';
  }

  return tenantId;
}

function ensureNamespace(pathname: string) {
  const segments = pathname.split('/');

  if (segments[1] !== 't') {
    return pathname;
  }

  if (segments[3] !== 'n') {
    const prefix = segments.slice(0, 3);
    const rest = segments.slice(3);
    return [...prefix, 'n', 'default', ...rest].join('/');
  }

  if (!segments[4]) {
    segments[4] = 'default';
    return segments.join('/');
  }

  return pathname;
}
