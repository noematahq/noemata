import { isLoopbackHost } from '@noemata/std/loopback_host.ts';
import { ts } from '@noemata/tinyschema';

/**
 * The server terminates TLS itself using a certificate/key pair you supply.
 * Enables HTTP/2 (with HTTP/1.1 fallback). Paths are resolved relative to the
 * server's working directory.
 */
interface ServerTLSConfigFile {
  file: { cert_path: string; key_path: string };
}

/**
 * How the server is served over TLS:
 * - `{ file }` — the server terminates TLS with the given certificate, which
 *   enables HTTP/2.
 * - `'external'` — an upstream proxy (nginx, Caddy, a load balancer, an
 *   ingress) terminates TLS. The server listens over plain HTTP. Session
 *   cookies are marked `Secure`, because the public endpoint is HTTPS.
 * - `'none'` — plain HTTP. Omitting the field is equivalent to `'none'`.
 *
 * To serve HTTP/2 with a generated certificate, run `noemata config`. The CLI
 * generates a certificate and points `file` at it.
 *
 * For production, prefer `'external'` and run the server over plain HTTP
 * behind a proxy that terminates TLS and HTTP/2. Besides the usual
 * operational benefits (certificate rotation, offloading), inbound requests
 * then go through Node's `http` module, so
 * `@opentelemetry/instrumentation-http` produces full server spans. The
 * `{ file }` mode runs HTTP/2, which that instrumentation does not record.
 * The server still emits inbound spans through a custom handler, with fewer
 * attributes. `{ file }` is meant for local development.
 */
export type ServerTLSConfig = ServerTLSConfigFile | 'external' | 'none';

export interface ServerConfig {
  enabled: boolean;
  /**
   * Whether the server compresses the responses it generates per request — API
   * JSON, the ClickHouse proxy, and the app-shell HTML. Defaults to `true`.
   *
   * Set `false` when a CDN or reverse proxy already compresses at the edge:
   * compressing twice spends CPU for nothing, since the proxy receives a body
   * that already carries `Content-Encoding` and can only pass it through. The
   * counterpart to `tls: 'external'` — same deployment, one layer up.
   *
   * That edge must compress `application/octet-stream`, which is what
   * ClickHouse serves query results as. Several proxies (Caddy included) omit
   * it from their default compressible-type list, and results are requested
   * uncompressed from ClickHouse (`ARROW_STREAM_SETTINGS`) precisely so the
   * transport can compress them — left raw they are several times larger.
   *
   * Static assets are unaffected either way: the build emits `.br`/`.gz`
   * siblings that `@fastify/static` serves directly, so turning this off does
   * not send them uncompressed.
   */
  compression?: boolean;
  /**
   * The port the server binds. A literal number is honoured verbatim;
   * `'auto'` resolves at runtime to a per-worktree port (the base port
   * plus the worktree's deterministic offset), so parallel worktrees
   * don't collide. Outside a worktree `'auto'` is just the base port.
   */
  port: number | 'auto';
  hostname: string;
  tls?: ServerTLSConfig;
}

/**
 * Whether the server listens on a loopback name without external TLS.
 */
export function isLoopbackOnlyServer(server: Pick<ServerConfig, 'hostname' | 'tls'>): boolean {
  return server.tls !== 'external' && isLoopbackHost(server.hostname);
}

/**
 * Whether the public endpoint is HTTPS — i.e. TLS is on, whether terminated by
 * the server (`file`) or upstream (`external`). Drives the cookie `Secure` flag
 * and the scheme peers use to reach the server. `'none'`/unset are plain HTTP.
 */
export function isServerSecure(server: Pick<ServerConfig, 'tls'>): boolean {
  return server.tls != null && server.tls !== 'none';
}

/** The URL scheme the server is reachable on. See {@link isServerSecure}. */
export function getServerScheme(server: Pick<ServerConfig, 'tls'>): 'http' | 'https' {
  return isServerSecure(server) ? 'https' : 'http';
}

const serverTLSConfigFileSchema = ts.exact<ServerTLSConfigFile>()(
  ts.robject({ file: ts.robject({ cert_path: ts.string(), key_path: ts.string() }) }),
);

const serverTLSConfigSchema = ts.exact<ServerTLSConfig>()(
  ts.oneOf([serverTLSConfigFileSchema, ts.string('external'), ts.string('none')]),
);

export const serverConfigSchema = ts.exact<ServerConfig>()(
  ts.object(
    {
      enabled: ts.boolean(),
      compression: ts.boolean(),
      port: ts.oneOf([ts.number(), ts.string('auto')]),
      hostname: ts.string(),
      tls: serverTLSConfigSchema,
    },
    {
      required: ['enabled', 'port', 'hostname'],
      description: 'Server configuration',
    },
  ),
);
