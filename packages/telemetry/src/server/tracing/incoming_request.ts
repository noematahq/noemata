import type { IncomingHttpHeaders } from 'node:http';
import { context, propagation, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import {
  ATTR_CLIENT_ADDRESS,
  ATTR_ERROR_TYPE,
  ATTR_HTTP_REQUEST_BODY_SIZE,
  ATTR_HTTP_REQUEST_METHOD,
  ATTR_NOEMATA_COMPONENT,
  ATTR_HTTP_RESPONSE_STATUS_CODE,
  ATTR_HTTP_ROUTE,
  ATTR_NETWORK_PROTOCOL_VERSION,
  ATTR_SERVER_ADDRESS,
  ATTR_SERVER_PORT,
  ATTR_URL_PATH,
  ATTR_URL_SCHEME,
  ATTR_USER_AGENT_ORIGINAL,
} from '../../shared/semconv.ts';
import { componentContext } from '../../shared/tracing/component_context.ts';
import { errorTypeOf } from '../../shared/tracing/error_type.ts';

const TRACER_SCOPE = '@noemata/telemetry/http-server';

/** Minimal request shape shared by Node's HTTP/1 `IncomingMessage` and HTTP/2 `Http2ServerRequest`. */
interface IncomingRequestInfo {
  headers: IncomingHttpHeaders;
  method?: string | undefined;
  url?: string | undefined;
  httpVersion?: string | undefined;
  socket?: { remoteAddress?: string | undefined; localPort?: number | undefined } | undefined;
}

/** Minimal response shape shared by Node's HTTP/1 `ServerResponse` and HTTP/2 `Http2ServerResponse`. */
interface ServerResponseInfo {
  statusCode: number;
  /** True once the full response has been sent; false when the connection closed mid-response. */
  writableEnded: boolean;
  once(event: 'finish' | 'close', listener: () => void): unknown;
}

/**
 * Open a `SERVER` span for an inbound HTTP request and run `handler` with the
 * span active. Continue the trace from a `traceparent` header when present.
 * End the span when the response finishes; mark it as an error if the
 * connection closes first.
 */
export function traceIncomingRequest(
  req: IncomingRequestInfo,
  res: ServerResponseInfo,
  handler: () => void,
): void {
  const parentContext = propagation.extract(context.active(), req.headers);
  const method = (req.method ?? 'GET').toUpperCase();
  const authority = parseAuthority(req.headers);

  const span = trace.getTracer(TRACER_SCOPE).startSpan(
    method,
    {
      kind: SpanKind.SERVER,
      attributes: {
        // Mark inbound requests as API work.
        [ATTR_NOEMATA_COMPONENT]: 'api',
        [ATTR_HTTP_REQUEST_METHOD]: method,
        [ATTR_URL_PATH]: pathOf(req.url),
        [ATTR_URL_SCHEME]: headerValue(req.headers[':scheme']) ?? 'https',
        ...optionalString(ATTR_NETWORK_PROTOCOL_VERSION, req.httpVersion),
        ...optionalString(ATTR_SERVER_ADDRESS, authority.host),
        ...optionalNumber(ATTR_SERVER_PORT, authority.port ?? req.socket?.localPort),
        ...optionalString(ATTR_CLIENT_ADDRESS, clientAddressOf(req.headers, req.socket)),
        ...optionalString(ATTR_USER_AGENT_ORIGINAL, headerValue(req.headers['user-agent'])),
        ...optionalNumber(ATTR_HTTP_REQUEST_BODY_SIZE, requestBodySize(req.headers)),
      },
    },
    parentContext,
  );

  let ended = false;
  const end = () => {
    if (ended) {
      return;
    }
    ended = true;
    if (res.writableEnded) {
      span.setAttribute(ATTR_HTTP_RESPONSE_STATUS_CODE, res.statusCode);
      if (res.statusCode >= 500) {
        span.setStatus({ code: SpanStatusCode.ERROR });
      }
    } else {
      // Leave `statusCode` unset when no complete response exists.
      span.setStatus({
        code: SpanStatusCode.ERROR,
        message: 'connection closed before response completed',
      });
    }
    span.end();
  };
  res.once('finish', end);
  res.once('close', end);

  // Set the component in the active context as well as on the span. The active
  // value takes precedence over the span attribute.
  context.with(componentContext(trace.setSpan(parentContext, span), 'api'), handler);
}

/**
 * Set the active server span name to `{METHOD} {route}` and record `http.route`.
 * Call from a Fastify `onRequest` hook. Does nothing when no span is recording.
 */
export function recordHttpServerRoute(method: string, route: string): void {
  const span = trace.getActiveSpan();
  if (!span?.isRecording()) {
    return;
  }
  span.updateName(`${method.toUpperCase()} ${route}`);
  span.setAttribute(ATTR_HTTP_ROUTE, route);
}

/**
 * Set `error.type` on the active server span. Call from a Fastify `onError`
 * hook. Does nothing when no span is recording.
 */
export function recordServerError(error: unknown): void {
  const span = trace.getActiveSpan();
  if (!span?.isRecording()) {
    return;
  }
  span.setAttribute(ATTR_ERROR_TYPE, errorTypeOf(error));
}

function pathOf(url: string | undefined): string {
  if (!url) {
    return '/';
  }
  const queryStart = url.indexOf('?');
  return queryStart === -1 ? url : url.slice(0, queryStart);
}

/** Split an HTTP `:authority` / `Host` value into host and optional port, handling IPv6 literals. */
function parseAuthority(headers: IncomingHttpHeaders): { host?: string; port?: number } {
  const authority = headerValue(headers[':authority']) ?? headerValue(headers.host);
  if (!authority) {
    return {};
  }
  if (authority.startsWith('[')) {
    const close = authority.indexOf(']');
    if (close === -1) {
      return { host: authority };
    }
    const rest = authority.slice(close + 1);
    return {
      host: authority.slice(1, close),
      port: rest.startsWith(':') ? toNonNegativeInt(rest.slice(1)) : undefined,
    };
  }
  const colon = authority.lastIndexOf(':');
  if (colon === -1) {
    return { host: authority };
  }
  return { host: authority.slice(0, colon), port: toNonNegativeInt(authority.slice(colon + 1)) };
}

/** The originating client address: the first `X-Forwarded-For` hop if present, else the socket peer. */
function clientAddressOf(
  headers: IncomingHttpHeaders,
  socket: IncomingRequestInfo['socket'],
): string | undefined {
  const forwarded = headerValue(headers['x-forwarded-for']);
  const firstHop = forwarded?.split(',')[0]?.trim();
  return firstHop || socket?.remoteAddress;
}

function requestBodySize(headers: IncomingHttpHeaders): number | undefined {
  return toNonNegativeInt(headerValue(headers['content-length']));
}

function toNonNegativeInt(value: string | undefined): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 ? n : undefined;
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function optionalString(key: string, value: string | undefined): Record<string, string> {
  return value === undefined || value === '' ? {} : { [key]: value };
}

function optionalNumber(key: string, value: number | undefined): Record<string, number> {
  return value === undefined ? {} : { [key]: value };
}
