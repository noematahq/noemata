import { resolveAuthentication } from '@noemata/app-config/config/api/authentication_config.ts';
import { isServerSecure } from '@noemata/app-config/config/api/server_config.ts';
import { isLoopbackHost } from '@noemata/std/loopback_host.ts';
import type { SingleTenantAppConfig } from '@noemata/app-config/config/app/single_tenant_config.ts';

/**
 * Returns a warning for a server that has no login (`api.authentication:
 * none`) and listens on an address that other machines can reach, or `null`.
 * Every client of such a server acts as the database instance identity.
 */
export function openServerWarning(config: Pick<SingleTenantAppConfig, 'api'>): string | null {
  const { hostname } = config.api.server;
  const authentication = resolveAuthentication(config.api.authentication);
  if (authentication.sign_in || authentication.basic || isLoopbackHost(hostname)) {
    return null;
  }
  return `The server has no login (api.authentication: none) and listens on ${hostname}. Anyone who can reach it acts as the database instance identity. Put access control in front of it, or enable sign_in or basic authentication.`;
}

/**
 * Returns a warning for a server that has a login and serves plain HTTP on an
 * address that other machines can reach, or `null`. Sign-in requests, Basic
 * headers, and session cookies then cross the network unencrypted.
 */
export function plainHTTPLoginWarning(config: Pick<SingleTenantAppConfig, 'api'>): string | null {
  const { server } = config.api;
  const authentication = resolveAuthentication(config.api.authentication);
  if (
    (!authentication.sign_in && !authentication.basic) ||
    isServerSecure(server) ||
    isLoopbackHost(server.hostname)
  ) {
    return null;
  }
  return `The server has a login and serves plain HTTP on ${server.hostname}. Passwords and session cookies cross the network unencrypted. Set api.server.tls to a certificate, or to external behind a proxy that terminates TLS.`;
}
