import { createSecureServer, type Http2SecureServer, type SecureServerOptions } from 'node:http2';
import type { FastifyServerFactory } from 'fastify';
import { traceIncomingRequest } from '@noemata/telemetry/server';
import type { TLSCertificate } from '../tls.ts';

/**
 * Chrome sends an `RST_STREAM` after every `304`, so a dev reload that
 * revalidates ~1200 unbundled modules exceeds Node's default burst of 1000
 * stream resets, and nghttp2 ends the session with a GOAWAY. Vite raises the
 * burst on its own dev server (vitejs/vite#21024); production keeps the default
 * as a rapid-reset guard.
 */
const DEV_SESSION_LIMITS = {
  streamResetBurst: 100_000,
  // Node applies the limit only when both options are set; 33 is its default rate.
  streamResetRate: 33,
} satisfies SecureServerOptions;

export interface HTTP2ServerOptions {
  tls: TLSCertificate;
  /** Raises the stream-reset limit for the dev server (see {@link DEV_SESSION_LIMITS}). */
  dev: boolean;
}

/**
 * A Fastify `serverFactory` that builds the HTTP/2 (TLS) server and opens a
 * `SERVER` span for every inbound request via {@link traceIncomingRequest}.
 *
 * `@opentelemetry/instrumentation-http` only patches Node's `http`/`https`
 * modules, so when Fastify runs over HTTP/2 inbound requests produce no server
 * span (only the outbound client spans that instrumentation still sees). Owning
 * server creation here lets us wrap each request in an active span before
 * Fastify's handler runs, so the handler's own spans nest under it.
 *
 * `allowHTTP1` keeps plain HTTP/1.1 clients (curl, health probes) working over
 * the same socket, matching the server Fastify would otherwise build.
 */
export function createTracingHTTP2ServerFactory({
  tls,
  dev,
}: HTTP2ServerOptions): FastifyServerFactory<Http2SecureServer> {
  return (handler) =>
    createSecureServer(
      { allowHTTP1: true, key: tls.key, cert: tls.cert, ...(dev ? DEV_SESSION_LIMITS : {}) },
      (req, res) => traceIncomingRequest(req, res, () => handler(req, res)),
    );
}
