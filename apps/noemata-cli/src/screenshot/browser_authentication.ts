import type { BasicAuth } from '@noemata/specs/model/auth/auth.ts';
import { basicAuthorization } from '../util/basic_authorization.ts';
import { insecureFetch } from './insecure_fetch.ts';

/** A cookie to seed into the browser before it navigates. */
export interface SessionCookie {
  name: string;
  value: string;
}

/**
 * What the capture gives the browser so that its API requests are
 * authenticated:
 *
 * - `none`: nothing, because the server serves a request without a login.
 * - `cookies`: the session cookies of a sign-in, seeded before navigation.
 * - `basic`: credentials that the browser sends in a Basic `Authorization`
 *   header on each request to the server.
 */
export type BrowserAuthentication =
  { none: {} } | { cookies: SessionCookie[] } | { basic: BasicAuth };

/**
 * Resolves browser authentication for `serverUrl` using `auth`:
 *
 * 1. A server that answers `/internal/auth/context` without credentials needs
 *    nothing, as a project's own server does (`api.authentication: none`).
 * 2. Otherwise it signs in and returns the session cookies. Only the server
 *    can create the signed and encrypted cookies.
 * 3. A server without sign-in answers 403. When it accepts `auth` in a Basic
 *    header (the `basic` method of `api.authentication`), the browser sends that header.
 *
 * `auth` is `null` when the project has no database credentials.
 * Throws when the server accepts `auth` neither way.
 */
export async function resolveBrowserAuthentication({
  serverUrl,
  auth,
  signal,
}: {
  serverUrl: string;
  auth: BasicAuth | null;
  signal: AbortSignal;
}): Promise<BrowserAuthentication> {
  // `insecureFetch` for the same reason the probe and the browser relax TLS:
  // a locally-managed server's certificate is mkcert- or self-signed.
  const contextURL = `${serverUrl}/internal/auth/context`;
  const open = await insecureFetch(contextURL, { signal });
  if (open.ok || auth === null) {
    return { none: {} };
  }

  const signIn = await insecureFetch(`${serverUrl}/internal/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ basic: { username: auth.username, password: auth.password } }),
    signal,
  });
  if (signIn.ok) {
    return { cookies: parseSetCookieHeaders(signIn.headers.getSetCookie()) };
  }
  if (signIn.status === 403) {
    const withHeader = await insecureFetch(contextURL, {
      headers: { authorization: basicAuthorization(auth) },
      signal,
    });
    if (withHeader.ok) {
      return { basic: auth };
    }
  }
  throw new Error(
    `Could not authenticate against ${serverUrl} as \`${auth.username}\` (HTTP ${signIn.status}). ` +
      'Check NOEMATA_USERNAME / NOEMATA_PASSWORD.',
  );
}

/**
 * The name/value pairs of a response's `Set-Cookie` headers, skipping any that
 * do not carry one. Exported for its own test — the parsing is the part of the
 * authenticated path that a live deployment exercises least.
 */
export function parseSetCookieHeaders(headers: readonly string[]): SessionCookie[] {
  return headers.map(parseSetCookie).filter((cookie): cookie is SessionCookie => cookie !== null);
}

/**
 * The name and value of one `Set-Cookie`; its attributes are re-set by the caller.
 * `null` for a header carrying no `=`, which is not a cookie — slicing on the
 * `-1` would otherwise truncate the name and hand the whole string back as the
 * value, and that pair would be injected into the browser.
 */
function parseSetCookie(header: string): SessionCookie | null {
  const pair = header.split(';', 1)[0];
  const separator = pair.indexOf('=');
  if (separator <= 0) {
    return null;
  }
  return { name: pair.slice(0, separator).trim(), value: pair.slice(separator + 1).trim() };
}
