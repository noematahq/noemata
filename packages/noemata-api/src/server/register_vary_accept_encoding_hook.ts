import type { FastifyInstance, FastifyReply } from 'fastify';

/**
 * Ensures every response advertises that it varies by `Accept-Encoding`.
 *
 * `@fastify/static`'s `preCompressed` option serves a `.br` or `.gz` sibling
 * based on the request's `Accept-Encoding`, but does not set `Vary` itself.
 * Without `Vary: Accept-Encoding`, a shared cache (CDN, corporate proxy) can
 * hand a brotli body to a client that only sent `Accept-Encoding: gzip`.
 *
 * Added globally rather than scoped to assets: appending to `Vary` is cheap
 * and correct for any response whose body could in principle differ by
 * encoding, and it removes any need to detect static-asset paths.
 *
 * The token is written lowercase on purpose. `@fastify/compress` sets its own
 * `Vary` on responses it compresses, deduplicating with a case-*sensitive*
 * `includes('accept-encoding')`; a title-cased token here slips past that check
 * and ships `Vary: Accept-Encoding, accept-encoding`. Lowercase satisfies both
 * a case-sensitive and a case-insensitive comparison, so it is the spelling
 * that stays deduplicated either way.
 */
export function registerVaryAcceptEncodingHook(app: FastifyInstance): void {
  app.addHook('onSend', async (_request, reply, _payload) => {
    appendVaryAcceptEncoding(reply);
  });
}

function appendVaryAcceptEncoding(reply: FastifyReply): void {
  const current = reply.getHeader('vary');
  if (current === undefined) {
    reply.header('vary', 'accept-encoding');
    return;
  }
  const text = Array.isArray(current) ? current.join(', ') : String(current);
  if (text.trim() === '*') {
    return;
  }
  if (/\baccept-encoding\b/i.test(text)) {
    return;
  }
  reply.header('vary', `${text}, accept-encoding`);
}
