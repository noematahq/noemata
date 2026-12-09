import { EventEmitter } from 'node:events';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { context, propagation, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  type ReadableSpan,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  recordHttpServerRoute,
  recordServerError,
  traceIncomingRequest,
} from './incoming_request.ts';

// W3C trace-context spec example identifiers.
const TRACE_ID = '0af7651916cd43dd8448eb211c80319c';
const PARENT_SPAN_ID = 'b7ad6b7169203331';

let exporter: InMemorySpanExporter;
let provider: BasicTracerProvider;

/** A stand-in for Node's HTTP/2 `Http2ServerResponse` — just the fields the span lifecycle reads. */
function fakeResponse(
  statusCode = 200,
  writableEnded = true,
): EventEmitter & { statusCode: number; writableEnded: boolean } {
  return Object.assign(new EventEmitter(), { statusCode, writableEnded });
}

function serializeSpan(span: ReadableSpan) {
  return {
    name: span.name,
    kind: span.kind,
    status: span.status.code,
    traceId: span.spanContext().traceId,
    parentSpanId: span.parentSpanContext?.spanId,
    attributes: Object.fromEntries(
      Object.entries(span.attributes).sort(([a], [b]) => a.localeCompare(b)),
    ),
  };
}

function installTracing(): void {
  exporter = new InMemorySpanExporter();
  provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
  trace.setGlobalTracerProvider(provider);
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());
}

async function uninstallTracing(): Promise<void> {
  context.disable();
  propagation.disable();
  trace.disable();
  await provider.shutdown();
}

describe('traceIncomingRequest', () => {
  beforeEach(installTracing);
  afterEach(uninstallTracing);

  it('opens a SERVER span active for the handler and exports it on finish', () => {
    const res = fakeResponse(200);
    let spanActiveInHandler = false;

    traceIncomingRequest(
      {
        headers: {
          ':authority': 'noemata.local:3000',
          ':scheme': 'https',
          'user-agent': 'curl/8.0',
        },
        method: 'get',
        url: '/health?verbose=1',
        httpVersion: '2.0',
      },
      res,
      () => {
        spanActiveInHandler = trace.getActiveSpan() !== undefined;
      },
    );

    expect(spanActiveInHandler).toBe(true);
    // The span stays open until the response finishes.
    expect(exporter.getFinishedSpans()).toHaveLength(0);

    res.emit('finish');

    const spans = exporter.getFinishedSpans();
    expect(spans).toHaveLength(1);
    expect(serializeSpan(spans[0])).toEqual({
      name: 'GET',
      kind: SpanKind.SERVER,
      status: SpanStatusCode.UNSET,
      traceId: expect.any(String),
      parentSpanId: undefined,
      attributes: {
        'http.request.method': 'GET',
        'http.response.status_code': 200,
        'network.protocol.version': '2.0',
        'noemata.component': 'api',
        'server.address': 'noemata.local',
        'server.port': 3000,
        'url.path': '/health',
        'url.scheme': 'https',
        'user_agent.original': 'curl/8.0',
      },
    });
  });

  it('captures client address, server port, and body size from headers/socket', () => {
    const res = fakeResponse(200);

    traceIncomingRequest(
      {
        headers: {
          ':authority': 'api.example:8443',
          'x-forwarded-for': '203.0.113.7, 10.0.0.1',
          'content-length': '512',
        },
        method: 'POST',
        url: '/x',
        socket: { remoteAddress: '10.0.0.1', localPort: 3000 },
      },
      res,
      () => {},
    );
    res.emit('finish');

    const [span] = exporter.getFinishedSpans();
    expect(span.attributes).toMatchObject({
      'client.address': '203.0.113.7', // leftmost X-Forwarded-For wins over the socket peer
      'server.address': 'api.example',
      'server.port': 8443, // authority port wins over socket.localPort
      'http.request.body.size': 512,
    });
  });

  it('parses an IPv6 authority and falls back to the socket for client/port', () => {
    const res = fakeResponse(200);

    traceIncomingRequest(
      {
        headers: { ':authority': '[::1]' },
        method: 'GET',
        url: '/',
        socket: { remoteAddress: '::1', localPort: 3000 },
      },
      res,
      () => {},
    );
    res.emit('finish');

    const [span] = exporter.getFinishedSpans();
    expect(span.attributes['server.address']).toBe('::1'); // brackets stripped, not '[::'
    expect(span.attributes['server.port']).toBe(3000); // no authority port -> socket.localPort
    expect(span.attributes['client.address']).toBe('::1'); // no XFF -> socket.remoteAddress
  });

  it('continues the caller trace from a traceparent header', () => {
    const res = fakeResponse(200);

    traceIncomingRequest(
      { headers: { traceparent: `00-${TRACE_ID}-${PARENT_SPAN_ID}-01` }, method: 'GET', url: '/' },
      res,
      () => {},
    );
    res.emit('finish');

    const [span] = exporter.getFinishedSpans();
    expect(span.spanContext().traceId).toBe(TRACE_ID);
    expect(span.parentSpanContext?.spanId).toBe(PARENT_SPAN_ID);
  });

  it('marks 5xx responses as errors', () => {
    const res = fakeResponse(503);

    traceIncomingRequest({ headers: {}, method: 'GET', url: '/' }, res, () => {});
    res.emit('finish');

    const [span] = exporter.getFinishedSpans();
    expect(span.status.code).toBe(SpanStatusCode.ERROR);
    expect(span.attributes['http.response.status_code']).toBe(503);
  });

  it('records a connection aborted before the response finished as an error, not a 200', () => {
    const res = fakeResponse(200, /* writableEnded */ false);

    traceIncomingRequest({ headers: {}, method: 'GET', url: '/' }, res, () => {});
    res.emit('close');
    res.emit('finish'); // guard: must not double-end or overwrite the aborted status

    const spans = exporter.getFinishedSpans();
    expect(spans).toHaveLength(1);
    expect(spans[0].status.code).toBe(SpanStatusCode.ERROR);
    // No real response was sent, so the misleading default 200 must not be recorded.
    expect(spans[0].attributes['http.response.status_code']).toBeUndefined();
  });
});

describe('recordHttpServerRoute', () => {
  beforeEach(installTracing);
  afterEach(uninstallTracing);

  it('renames the active server span and sets http.route', () => {
    const res = fakeResponse(200);
    const route = '/t/:tenantId/n/:namespaceId/api/frames';

    traceIncomingRequest(
      { headers: {}, method: 'POST', url: '/t/acme/n/default/api/frames' },
      res,
      () => {
        recordHttpServerRoute('post', route);
      },
    );
    res.emit('finish');

    const [span] = exporter.getFinishedSpans();
    expect(span.name).toBe(`POST ${route}`);
    expect(span.attributes['http.route']).toBe(route);
  });

  it('is a no-op when no span is active', () => {
    expect(() => recordHttpServerRoute('GET', '/x')).not.toThrow();
  });
});

describe('recordServerError', () => {
  beforeEach(installTracing);
  afterEach(uninstallTracing);

  it('tags the active server span with the error class', () => {
    class ResponseError extends Error {}
    const res = fakeResponse(500);

    traceIncomingRequest({ headers: {}, method: 'GET', url: '/' }, res, () => {
      recordServerError(new ResponseError('boom'));
    });
    res.emit('finish');

    const [span] = exporter.getFinishedSpans();
    expect(span.attributes['error.type']).toBe('ResponseError');
    expect(span.status.code).toBe(SpanStatusCode.ERROR); // 500 response -> ERROR
  });

  it('is a no-op when no span is active', () => {
    expect(() => recordServerError(new Error('x'))).not.toThrow();
  });
});
