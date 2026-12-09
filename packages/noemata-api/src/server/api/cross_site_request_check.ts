import type { IncomingHttpHeaders } from 'node:http';
import type { FastifyInstance } from 'fastify';
import { ForbiddenError } from '@noemata/tinyschema/oats';
import { sendResponseError } from './send_response_error.ts';

/**
 * `Sec-Fetch-Site` values sent by requests from another origin. `same-site`
 * includes requests from another port on the same host.
 */
const CROSS_SITE_FETCH_SITES: ReadonlySet<string> = new Set(['cross-site', 'same-site']);

declare module 'fastify' {
  interface FastifyContextConfig {
    /**
     * Set on a route that a page on another origin may request, such as a
     * page that a link on another site opens. Every other route refuses those
     * requests.
     */
    acceptsCrossSiteRequests?: true;
  }
}

/** Whether `Sec-Fetch-Site` identifies a request from another origin. */
export function isCrossSiteRequest(headers: IncomingHttpHeaders): boolean {
  const site = headers['sec-fetch-site'];
  return typeof site === 'string' && CROSS_SITE_FETCH_SITES.has(site);
}

/**
 * Registers an `onRequest` hook that returns 403 for `cross-site` and
 * `same-site` requests unless the matched route sets
 * `acceptsCrossSiteRequests`.
 */
export function registerCrossSiteRequestCheck(root: FastifyInstance): void {
  root.addHook('onRequest', async (request, reply) => {
    if (
      request.routeOptions.config.acceptsCrossSiteRequests === true ||
      !isCrossSiteRequest(request.headers)
    ) {
      return;
    }
    sendResponseError(
      reply,
      new ForbiddenError('The server does not accept this request from another site.'),
    );
    return reply;
  });
}
