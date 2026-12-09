import type { FastifyInstance, FastifyPluginCallback } from 'fastify';
import type { APISpec } from '@noemata/specs/api/api.ts';
import {
  OTLP_PROXY_PATH,
  OTLP_SIGNALS,
  OTLPExportSpec,
  type OTLPSignal,
} from '@noemata/specs/api/otlp/otlp_specs.ts';
import { url } from '@noemata/std/url.ts';
import { InternalError, ServiceUnavailableError } from '@noemata/tinyschema/oats';
import { createAPIFromSchema } from '@noemata/noemata-api/fastify/create_api_from_schema.ts';
import { pickForwardedHeaders } from '../forwarded_headers.ts';

/**
 * Cap on a single OTLP export. Tighter than the server-wide
 * `API_SERVER_BODY_LIMIT_BYTES`, which is sized for authenticated
 * working-directory writes — these routes are unauthenticated and should not
 * inherit that budget.
 */
const OTLP_BODY_LIMIT_BYTES = 4 * 1024 * 1024;

/** Only to stop a wedged collector pinning requests open; exporters retry. */
const UPSTREAM_TIMEOUT_MS = 30_000;

/** What the collector needs to decode the body — notably not the session cookie. */
const FORWARDED_REQUEST_HEADERS: readonly string[] = ['content-type', 'content-encoding'];

interface OTLPProxyDeps {
  /** Collector base URL, or `null` when the proxy is disabled. */
  upstream: string | null;
}

/**
 * OTLP/HTTP endpoints that forward browser telemetry to the collector — see
 * {@link OTLPExportSpec} for what the forwarding guarantees.
 *
 * Registered outside the authenticated subtree: an export needs no session,
 * tenant config or auth, all of which every browser would otherwise pay for
 * every few seconds.
 */
export function createOTLPProxyPlugin(deps: OTLPProxyDeps): FastifyPluginCallback {
  return (instance: FastifyInstance, _opts, done) => {
    const { upstream } = deps;
    if (upstream === null) {
      done();
      return;
    }

    // Buffer both encodings verbatim. Fastify's global parser would decode the
    // JSON, forcing a re-serialize on the way out — slower, and a round-trip
    // the proxy has no reason to risk.
    instance.addContentTypeParser(
      ['application/json', 'application/x-protobuf'],
      { parseAs: 'buffer', bodyLimit: OTLP_BODY_LIMIT_BYTES },
      (_request, body, next) => {
        next(null, body);
      },
    );

    // An arrow, not a hoisted declaration: hoisting would defeat the narrowing
    // of `upstream` to a non-null string above.
    const forward = async (
      body: unknown,
      headers: Record<string, string | string[] | undefined>,
      otlpSignal: OTLPSignal,
    ): Promise<Response> => {
      if (!Buffer.isBuffer(body)) {
        // Unreachable via the parsers above; narrows `unknown` for `fetch`
        // without a cast, and catches a future parser change. Not a 503: the
        // collector is fine, and no amount of retrying would fix this.
        throw new InternalError('OTLP body was not read as bytes');
      }

      const forwardedHeaders = pickForwardedHeaders(headers, FORWARDED_REQUEST_HEADERS);

      const endpoint = url.join(upstream, `v1/${otlpSignal}`);
      try {
        return await fetch(endpoint, {
          method: 'POST',
          headers: forwardedHeaders,
          body,
          // Not tied to the client's connection, unlike the ClickHouse proxy:
          // the body is already in hand, and the most valuable exports — the
          // page-hide flush of web vitals and unload spans — arrive on a
          // connection the browser drops immediately after.
          signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
        });
      } catch (cause) {
        // An unreachable collector is expected here, not a server bug. 503 is
        // retryable, so exporters back off and resend rather than drop.
        throw new ServiceUnavailableError(`Collector at ${endpoint} is unreachable`, { cause });
      }
    };

    const api = createAPIFromSchema<APISpec>()(instance);
    for (const signal of OTLP_SIGNALS) {
      api.post(
        `${OTLP_PROXY_PATH}/v1/${signal}`,
        {
          spec: OTLPExportSpec.post,
          // Required: this route forwards `content-encoding` upstream, so
          // decompressing here would hand the collector plain bytes still
          // labelled `gzip`, which it cannot parse.
          decompress: false,
          // Worth it: the reply is a fixed ~20-byte ack. `passthrough` sends a
          // stream, and streams skip the plugin's size threshold, so brotli
          // would run on every export only to make it bigger.
          compress: false,
        },
        async (request, response) =>
          response.passthrough(await forward(request.params.body, request.headers, signal)),
      );
    }

    done();
  };
}
