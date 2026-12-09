import { createHash } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Http2ServerRequest } from 'node:http2';
import parseBasicAuth from 'basic-auth';

function hashUserId(username: string): string {
  return createHash('sha256').update(username).digest('hex');
}

/** Returns the hashed user identifier of `username`, or `undefined` when `username` is empty. */
export function userIdFromUsername(username: string): string | undefined {
  return username === '' ? undefined : hashUserId(username);
}

/**
 * Derive a hashed user identifier by parsing the Basic auth header
 * directly from the raw request. The bootstrap data of a page without an auth
 * context gets its user id from this function.
 */
export function userIdFromRequest(req: IncomingMessage | Http2ServerRequest): string | undefined {
  // basic-auth reads only req.headers.authorization, which both
  // IncomingMessage and Http2ServerRequest carry via IncomingHttpHeaders.
  const credentials = parseBasicAuth(req as IncomingMessage);
  if (!credentials || credentials.name === '') {
    return undefined;
  }
  return hashUserId(credentials.name);
}
