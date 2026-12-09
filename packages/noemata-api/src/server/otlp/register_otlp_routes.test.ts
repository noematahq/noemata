import { gunzipSync, gzipSync } from 'node:zlib';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FastifyRequestContextPlugin } from '@noemata/noemata-api/fastify/fastify_request_context_plugin.ts';
import { API_SERVER_BODY_LIMIT_BYTES } from '../api/api_body_limit.ts';
import { registerCompression } from '../register_compression.ts';
import { createOTLPProxyPlugin } from './register_otlp_routes.ts';
import { startStubCollector, type StubCollector } from './testing/stub_collector.ts';

/**
 * Mirrors `createAPIServer`: the same body limit, and compression registered
 * ahead of the routes. Both matter here — a bare Fastify would apply neither,
 * and this proxy's contract is about bytes surviving end to end, which is
 * exactly what a compression layer is in a position to break.
 */
async function buildServer(upstream: string | null): Promise<FastifyInstance> {
  const app = Fastify({ bodyLimit: API_SERVER_BODY_LIMIT_BYTES });
  await registerCompression(app, { compression: true });
  await app.register(FastifyRequestContextPlugin);
  await app.register(createOTLPProxyPlugin({ upstream }));
  await app.ready();
  return app;
}

describe('createOTLPProxyPlugin', () => {
  let collector: StubCollector;
  let app: FastifyInstance | undefined;

  beforeEach(async () => {
    collector = await startStubCollector();
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
    await collector.close();
  });

  it.each([
    ['/internal/otlp/v1/traces', '/v1/traces'],
    ['/internal/otlp/v1/logs', '/v1/logs'],
    ['/internal/otlp/v1/metrics', '/v1/metrics'],
  ])('routes %s to the collector at %s', async (route, expectedPath) => {
    app = await buildServer(collector.url);

    const response = await app.inject({
      method: 'POST',
      url: route,
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ resourceSpans: [] }),
    });

    expect(response.statusCode).toBe(200);
    expect(collector.exports).toHaveLength(1);
    expect(collector.exports[0].url).toBe(expectedPath);
  });

  it('forwards a JSON body as raw bytes, without reserializing it', async () => {
    app = await buildServer(collector.url);

    // Key ordering and spacing survive only if the body is never parsed. A
    // re-serialized payload would come out canonicalized.
    const payload = '{"resourceSpans":[],  "zzz":1, "aaa":2}';

    const response = await app.inject({
      method: 'POST',
      url: '/internal/otlp/v1/traces',
      headers: { 'content-type': 'application/json' },
      payload,
    });

    expect(response.statusCode).toBe(200);
    expect(collector.exports[0].body.toString('utf8')).toBe(payload);
    expect(collector.exports[0].contentType).toBe('application/json');
  });

  it('forwards a protobuf body byte-for-byte', async () => {
    app = await buildServer(collector.url);

    // Arbitrary non-UTF8 bytes: anything that mangles them (a text decode, a
    // JSON round-trip) shows up as a mismatch here.
    const payload = Buffer.from([0x0a, 0xff, 0x00, 0x1b, 0x80, 0x7f, 0xfe]);

    const response = await app.inject({
      method: 'POST',
      url: '/internal/otlp/v1/traces',
      headers: { 'content-type': 'application/x-protobuf' },
      payload,
    });

    expect(response.statusCode).toBe(200);
    expect(collector.exports[0].body.equals(payload)).toBe(true);
    expect(collector.exports[0].contentType).toBe('application/x-protobuf');
  });

  it('forwards a gzipped body still compressed, and says so', async () => {
    // The compression plugin decompresses request bodies by default, which
    // would hand the collector plain bytes labelled `gzip` — unparseable. The
    // header and the body have to agree for the collector to decompress.
    app = await buildServer(collector.url);
    const original = Buffer.from('compressed-otlp-body');

    await app.inject({
      method: 'POST',
      url: '/internal/otlp/v1/traces',
      headers: { 'content-type': 'application/x-protobuf', 'content-encoding': 'gzip' },
      payload: gzipSync(original),
    });

    const received = collector.exports[0];
    expect(received.contentEncoding).toBe('gzip');
    expect(gunzipSync(received.body).toString()).toBe(original.toString());
  });

  it('does not leak the session cookie to the collector', async () => {
    app = await buildServer(collector.url);

    await app.inject({
      method: 'POST',
      url: '/internal/otlp/v1/traces',
      headers: { 'content-type': 'application/json', cookie: 'session=super-secret' },
      payload: '{}',
    });

    expect(collector.exports[0].cookie).toBeUndefined();
  });

  it('passes the collector response back unchanged, including partial success', async () => {
    await collector.close();
    collector = await startStubCollector((res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ partialSuccess: { rejectedSpans: 2, errorMessage: 'nope' } }));
    });
    app = await buildServer(collector.url);

    const response = await app.inject({
      method: 'POST',
      url: '/internal/otlp/v1/traces',
      headers: { 'content-type': 'application/json' },
      payload: '{}',
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({
      partialSuccess: { rejectedSpans: 2, errorMessage: 'nope' },
    });
  });

  it('relays a collector rejection verbatim so exporters see the real status', async () => {
    await collector.close();
    collector = await startStubCollector((res) => {
      res.writeHead(429, { 'content-type': 'text/plain' });
      res.end('slow down');
    });
    app = await buildServer(collector.url);

    const response = await app.inject({
      method: 'POST',
      url: '/internal/otlp/v1/traces',
      headers: { 'content-type': 'application/json' },
      payload: '{}',
    });

    expect(response.statusCode).toBe(429);
    expect(response.body).toBe('slow down');
  });

  it('answers 503 when the collector is unreachable, so exporters retry', async () => {
    const unreachable = collector.url;
    await collector.close();
    app = await buildServer(unreachable);

    const response = await app.inject({
      method: 'POST',
      url: '/internal/otlp/v1/traces',
      headers: { 'content-type': 'application/json' },
      payload: '{}',
    });

    expect(response.statusCode).toBe(503);
  });

  it('tolerates a collector URL with a trailing slash', async () => {
    app = await buildServer(`${collector.url}/`);

    const response = await app.inject({
      method: 'POST',
      url: '/internal/otlp/v1/traces',
      headers: { 'content-type': 'application/json' },
      payload: '{}',
    });

    expect(response.statusCode).toBe(200);
    expect(collector.exports[0].url).toBe('/v1/traces');
  });

  it('leaves the rest of the API’s JSON parsing alone', async () => {
    // The plugin replaces the `application/json` parser with one that yields
    // raw bytes. That must stay inside its own scope: if it leaked, every JSON
    // route in the app would start receiving Buffers instead of objects.
    const parent = Fastify();
    await parent.register(FastifyRequestContextPlugin);
    await parent.register(createOTLPProxyPlugin({ upstream: collector.url }));

    let received: unknown;
    parent.post('/sibling', (request, reply) => {
      received = request.body;
      return reply.send({ ok: true });
    });
    await parent.ready();

    try {
      await parent.inject({
        method: 'POST',
        url: '/sibling',
        headers: { 'content-type': 'application/json' },
        payload: JSON.stringify({ parsed: true }),
      });

      expect(received).toEqual({ parsed: true });
    } finally {
      await parent.close();
    }
  });

  it('registers no routes when the proxy is disabled', async () => {
    app = await buildServer(null);

    const response = await app.inject({
      method: 'POST',
      url: '/internal/otlp/v1/traces',
      headers: { 'content-type': 'application/json' },
      payload: '{}',
    });

    expect(response.statusCode).toBe(404);
    expect(collector.exports).toHaveLength(0);
  });

  // The two sizes below bracket the route's 4 MiB cap. Both matter: the server
  // as a whole allows 8 MiB (API_SERVER_BODY_LIMIT_BYTES), so a 5 MiB body can
  // only be rejected by this route's own limit — drop it and this passes 200 —
  // while the 3 MiB body catches a limit set too low to carry a real batch.
  it('rejects a body over the route’s limit, tighter than the server-wide one', async () => {
    app = await buildServer(collector.url);

    const response = await app.inject({
      method: 'POST',
      url: '/internal/otlp/v1/traces',
      headers: { 'content-type': 'application/json' },
      payload: Buffer.alloc(5 * 1024 * 1024, 0x20),
    });

    expect(response.statusCode).toBe(413);
    expect(collector.exports).toHaveLength(0);
  });

  it('accepts a batch well above any real one', async () => {
    app = await buildServer(collector.url);

    const payload = Buffer.alloc(1024 * 1024, 0x20);

    const response = await app.inject({
      method: 'POST',
      url: '/internal/otlp/v1/traces',
      headers: { 'content-type': 'application/json' },
      payload,
    });

    expect(response.statusCode).toBe(200);
    expect(collector.exports[0].body.length).toBe(payload.length);
  });
});
