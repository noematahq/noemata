import type { BasicAuth } from '@noemata/specs/model/auth/auth.ts';
import { basicAuthorization } from '../util/basic_authorization.ts';
import type { CDPSession } from './cdp_session.ts';

/** The part of a `Fetch.requestPaused` event that the capture reads. */
interface PausedRequest {
  requestId: string;
  request: { headers: Record<string, string> };
}

/**
 * Makes the page send `auth` in a Basic `Authorization` header on each request
 * to the origin of `url`, for the lifetime of `session`. Chrome pauses those
 * requests, and each one continues with its own headers and the added one.
 *
 * Requests to other origins are not paused and get no header, so a frame that
 * loads an image from another host does not send the credentials there.
 * `Network.setExtraHTTPHeaders` would add the header to every request.
 */
export async function authorizeRequests(
  session: Pick<CDPSession, 'on' | 'send'>,
  options: { url: string; auth: BasicAuth; signal: AbortSignal },
): Promise<void> {
  const { url, auth, signal } = options;
  const authorization = basicAuthorization(auth);
  session.on('Fetch.requestPaused', (params) => {
    const { requestId, request } = params as PausedRequest;
    const headers = Object.entries({ ...request.headers, Authorization: authorization }).map(
      ([name, value]) => ({ name, value }),
    );
    // A request that was cancelled while it was paused has nothing to continue.
    session.send('Fetch.continueRequest', { requestId, headers }, signal).catch(() => {});
  });
  await session.send(
    'Fetch.enable',
    { patterns: [{ urlPattern: `${new URL(url).origin}/*` }] },
    signal,
  );
}
