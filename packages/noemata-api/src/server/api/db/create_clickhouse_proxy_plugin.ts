import { AUTHENTICATION_FAILED } from '@noemata/clickhouse/shared/clickhouse_errors.ts';
import type { APISpec } from '@noemata/specs/api/api.ts';
import {
  CLICKHOUSE_PROXY_PATH,
  ClickHouseProxySpec,
} from '@noemata/specs/api/db/clickhouse_proxy_specs.ts';
import { resolveClickHouseReadOnlyLevel } from '@noemata/specs/model/db/clickhouse_query_settings.ts';
import { QUERY_KIND_HEADER } from '@noemata/std/db_work.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import { DB_PROXY_TIMING_HEADER, formatDBProxyTiming } from '@noemata/std/db_proxy_timing.ts';
import { InternalError, type OpenAPIResponsesObject } from '@noemata/tinyschema/oats';
import { createAPIFromSchema } from '@noemata/noemata-api/fastify/create_api_from_schema.ts';
import type { ResponseFactory } from '@noemata/noemata-api/fastify/response.ts';
import type { FastifyAPIRequestOf } from '@noemata/noemata-api/fastify/types.ts';
import { pickForwardedHeaders } from '../../forwarded_headers.ts';
import type { AuthenticatedAPI, AuthenticatedPlugin } from '../auth/auth_context.ts';
import { getClickHouseConnection } from './get_clickhouse_connection.ts';

/**
 * The ClickHouse HTTP pass-through (see {@link ClickHouseProxySpec}), in its
 * own encapsulated scope so it can read every request body as raw bytes.
 *
 * ClickHouse treats a POST body as opaque bytes whatever the `content-type`
 * claims, and this route promises the same. Any parser that decodes — Fastify's
 * built-in `application/json` one above all — yields a value the proxy cannot
 * forward, so the scope drops the inherited parsers and installs a catch-all
 * instead. Both halves matter: a catch-all is consulted only after the exact and
 * prefix matches, so on its own the inherited parsers would still win.
 *
 * Parsers are encapsulated per plugin scope, so this leaves body parsing on
 * every other route untouched.
 */
export function createClickHouseProxyPlugin(): AuthenticatedPlugin {
  return (instance, _opts, done) => {
    instance.removeAllContentTypeParsers();
    instance.addContentTypeParser('*', { parseAs: 'buffer' }, (_request, body, next) => {
      next(null, body);
    });

    const api: AuthenticatedAPI = createAPIFromSchema<APISpec>()(instance);

    // With `run_as: user`, the forwarded statement runs with the request's
    // credentials, so ClickHouse checks them.
    const config = { databaseChecksCredentials: true } as const;

    api.get(CLICKHOUSE_PROXY_PATH, { spec: ClickHouseProxySpec.get, config }, (request, response) =>
      handleProxy(request, response, { withBody: false }),
    );

    api.post(
      CLICKHOUSE_PROXY_PATH,
      { spec: ClickHouseProxySpec.post, config },
      (request, response) => handleProxy(request, response, { withBody: true }),
    );

    done();
  };
}

/**
 * Request headers a client may contribute to the upstream ClickHouse request.
 * Everything else it sends — the session cookie above all, which wraps the
 * user's database credentials — would only be recorded in ClickHouse's query
 * and access logs. The credentials upstream are set (and any the client tried
 * to supply stripped) by `ClickHouseConnection.request`.
 */
const FORWARDED_REQUEST_HEADERS: readonly string[] = [
  'content-type',
  // The scheduling class the browser's channel declared; read back by
  // `ClickHouseConnection.request` to pick the work queue.
  QUERY_KIND_HEADER,
  // W3C trace context, so the ClickHouse-side span joins the browser's trace.
  'traceparent',
  'tracestate',
  'baggage',
];

/**
 * All either proxy route sends. `passthrough` does not depend on the responses
 * an operation declares, so the shared handler is written against it rather than
 * against one route's `ResponseFactory`.
 */
type ProxyResponse = Pick<ResponseFactory<OpenAPIResponsesObject>, 'passthrough'>;

async function handleProxy(
  request: FastifyAPIRequestOf<AuthenticatedAPI>,
  response: ProxyResponse,
  options: { withBody: boolean },
) {
  const connection = await getClickHouseConnection(request);

  const search = request.url.includes('?') ? request.url.slice(request.url.indexOf('?') + 1) : '';

  // Node lowercases inbound header names, and HTTP/2 pseudo-headers (`:method`,
  // `:path`, …) fall out of the allowlist along with everything else.
  const headers = pickForwardedHeaders(request.headers, FORWARDED_REQUEST_HEADERS);

  // `content-length` is left to `fetch`, which sets it from the buffer below.
  const body = options.withBody ? readBody(request) : null;

  // The signal aborts when the browser abandons the request, on a query change,
  // block unmount, navigation, or tab close. Aborting the upstream request
  // makes ClickHouse cancel the query. The server's error handler answers the
  // abort with an empty 499.
  const { response: upstream, timing } = await connection.request({
    method: request.method,
    search,
    headers,
    body,
    readOnlyLevel: resolveClickHouseReadOnlyLevel(
      fromExternalVariant(request.context.config.db).value.readonly,
    ),
    signal: request.context.signal,
  });

  // What this hop spent, so the client can separate the wait for a permit
  // and the relay from its own compile and decode. ClickHouse sends no
  // `Server-Timing`, so this overwrites no upstream header.
  return response.passthrough(withAPIStatus(upstream), {
    [DB_PROXY_TIMING_HEADER]: formatDBProxyTiming(timing),
  });
}

/**
 * Returns `upstream`, or a copy with status 401 when ClickHouse rejected the
 * credentials. ClickHouse sends 403 for rejected credentials and for a missing
 * grant, and only its `X-ClickHouse-Exception-Code` header tells them apart.
 * The rest of the API answers rejected credentials with 401, and the browser
 * then signs the user out. A missing grant keeps its 403.
 */
function withAPIStatus(upstream: Response): Response {
  if (upstream.headers.get('x-clickhouse-exception-code') !== AUTHENTICATION_FAILED) {
    return upstream;
  }
  return new Response(upstream.body, {
    status: 401,
    statusText: 'Unauthorized',
    headers: upstream.headers,
  });
}

/**
 * The bytes to forward upstream. The scope's catch-all parser reads every body
 * as a `Buffer`; a request that carries no body at all skips parsing entirely
 * and arrives without one. Anything else means a parser decoded the body, which
 * would silently forward an empty query — so it fails loudly instead.
 */
function readBody(request: FastifyAPIRequestOf<AuthenticatedAPI>): Buffer | null {
  const parsed = request.params.body;
  if (parsed === undefined || parsed === null) {
    return null;
  }
  if (!Buffer.isBuffer(parsed)) {
    throw new InternalError('ClickHouse proxy body was not read as bytes');
  }
  return parsed;
}
