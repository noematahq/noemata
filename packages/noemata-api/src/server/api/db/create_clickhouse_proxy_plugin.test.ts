import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { ClickHouseChannel } from '@noemata/clickhouse/client/channel.ts';
import { parseDBProxyTiming } from '@noemata/std/db_proxy_timing.ts';
import type { ClickHouseConnection } from '@noemata/clickhouse/client/connection.ts';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import { createAPIErrorHandler } from '../api_error_handler.ts';
import { createClickHouseProxyPlugin } from './create_clickhouse_proxy_plugin.ts';

const PROXY_URL = '/internal/db/clickhouse/_proxy?query=SELECT+1';

const MULTIPART_BOUNDARY = 'noemata-external-table';

/** Invalid UTF-8, so a body read as a string could not round-trip it. */
const ARROW_BYTES = Buffer.from([0xff, 0xfe, 0x00, 0x01, 0x41, 0x52, 0x52, 0x4f, 0x57]);

/** What `executeWithExternalTables` posts: SQL plus a binary Arrow table. */
const MULTIPART_BODY = Buffer.concat([
  Buffer.from(
    `--${MULTIPART_BOUNDARY}\r\n` +
      'Content-Disposition: form-data; name="query"\r\n\r\n' +
      'SELECT * FROM ext\r\n' +
      `--${MULTIPART_BOUNDARY}\r\n` +
      'Content-Disposition: form-data; name="ext"; filename="ext"\r\n' +
      'Content-Type: application/octet-stream\r\n\r\n',
  ),
  ARROW_BYTES,
  Buffer.from(`\r\n--${MULTIPART_BOUNDARY}--\r\n`),
]);

/** Test config with a ClickHouse address and default database. */
const TEST_CONFIG = { db: { clickhouse: { hosts: 'http://ch.test:8123' } } };

type ProxyRequest = Parameters<ClickHouseConnection['request']>[0];

/**
 * A real Fastify instance with the proxy plugin registered, plus the pieces the
 * plugin expects from the authenticated subtree it normally lives in. Content
 * types are the whole point here, so nothing short of a booted instance
 * exercises the code under test — `inject` keeps it in-process.
 */
/** What the stubbed hop reports spending. */
const STUB_TIMING = { queueS: 0.012, upstreamS: 0.25 };

function buildApp({ onProxy }: { onProxy?: (request: ProxyRequest) => Promise<Response> } = {}) {
  const channel = new ClickHouseChannel({
    hosts: 'http://ch.test:8123',
    coordination: 'none',
  });
  const connection = channel.as({
    auth: { username: 'default', password: '' },
    database: 'default',
  });
  const calls: ProxyRequest[] = [];
  connection.request = async (request) => {
    calls.push(request);
    const response = onProxy ? await onProxy(request) : new Response('ok', { status: 200 });
    return { response, timing: STUB_TIMING };
  };

  // One per request. A test aborts one to simulate its client disconnecting.
  const disconnects: AbortController[] = [];
  const app = Fastify();

  app.addHook('onRequest', (request, _reply, done) => {
    const disconnect = new AbortController();
    disconnects.push(disconnect);
    // Stands in for the session/auth plugins, which are not what these tests
    // are about. `context` is typed by the authenticated subtree's type
    // provider, which a bare instance does not carry.
    (request as { context: unknown }).context = {
      user: { username: 'default' },
      client: { asCurrentUser: connection },
      config: TEST_CONFIG,
      signal: disconnect.signal,
    };
    done();
  });

  // A sibling in the parent scope: its body must still be parsed as JSON, which
  // is what proves the proxy's raw-bytes parser stayed encapsulated.
  app.post('/sibling', async (request) => ({ parsed: request.body }));

  app.setErrorHandler(createAPIErrorHandler(SILENT_LOGGER));
  app.register(createClickHouseProxyPlugin());

  return { app, calls, disconnects };
}

/** The bytes the proxy handed upstream, or `null` when it forwarded no body. */
function forwardedBody(request: ProxyRequest): Buffer | null {
  const { body } = request;
  if (body === null) {
    return null;
  }
  if (!Buffer.isBuffer(body)) {
    throw new Error(`Expected the proxy to forward bytes, got ${typeof body}`);
  }
  return body;
}

describe('ClickHouse proxy body forwarding', () => {
  it.each([
    // The silent failure this route used to have: Fastify's built-in parser
    // decoded the body to an object, which reached ClickHouse as no query.
    ['application/json', '{"query":"SELECT 1"}'],
    // Same content type, a body that is not JSON at all — ClickHouse never
    // interprets it, so neither may the proxy.
    ['application/json', 'SELECT 1'],
    ['text/plain', 'SELECT 1'],
    ['application/x-www-form-urlencoded', 'query=SELECT+1'],
  ])('forwards a %s body verbatim', async (contentType, payload) => {
    const { app, calls } = buildApp();

    const response = await app.inject({
      method: 'POST',
      url: PROXY_URL,
      headers: { 'content-type': contentType },
      payload,
    });

    expect(response.statusCode).toBe(200);
    expect(calls).toHaveLength(1);
    expect(forwardedBody(calls[0]!)?.toString()).toBe(payload);
  });

  it('forwards a multipart body byte for byte', async () => {
    // The browser's external-table queries take this path, so a body read as
    // anything but raw bytes corrupts the Arrow payload.
    const { app, calls } = buildApp();

    const response = await app.inject({
      method: 'POST',
      url: PROXY_URL,
      headers: { 'content-type': `multipart/form-data; boundary=${MULTIPART_BOUNDARY}` },
      payload: MULTIPART_BODY,
    });

    expect(response.statusCode).toBe(200);
    expect(forwardedBody(calls[0]!)?.equals(MULTIPART_BODY)).toBe(true);
  });

  it('forwards a body sent without a content type', async () => {
    const { app, calls } = buildApp();

    const response = await app.inject({ method: 'POST', url: PROXY_URL, payload: 'SELECT 1' });

    expect(response.statusCode).toBe(200);
    expect(forwardedBody(calls[0]!)?.toString()).toBe('SELECT 1');
  });

  it("carries the browser's declared query kind through to the relay", async () => {
    // The kind is what the channel schedules on, and the relay can only read it
    // off the inbound headers — so it has to survive the Fastify → Headers copy.
    const { app, calls } = buildApp();

    await app.inject({
      method: 'POST',
      url: PROXY_URL,
      headers: { 'content-type': 'text/plain', 'x-noemata-query-kind': 'autocomplete' },
      payload: 'SELECT 1',
    });

    expect(calls[0]!.headers.get('x-noemata-query-kind')).toBe('autocomplete');
  });

  it('forwards no body for a bodyless POST or a GET', async () => {
    const { app, calls } = buildApp();

    const posted = await app.inject({ method: 'POST', url: PROXY_URL });
    const fetched = await app.inject({ method: 'GET', url: PROXY_URL });

    expect([posted.statusCode, fetched.statusCode]).toEqual([200, 200]);
    expect(calls.map(forwardedBody)).toEqual([null, null]);
  });

  it('leaves JSON parsing intact on routes outside the proxy scope', async () => {
    const { app } = buildApp();

    const response = await app.inject({
      method: 'POST',
      url: '/sibling',
      headers: { 'content-type': 'application/json' },
      payload: '{"query":"SELECT 1"}',
    });

    expect(response.json()).toEqual({ parsed: { query: 'SELECT 1' } });
  });
});

describe('ClickHouse proxy cancellation', () => {
  it("aborts the upstream request with the request's signal", async () => {
    let enteredProxy!: () => void;
    const entered = new Promise<void>((resolve) => {
      enteredProxy = resolve;
    });
    let releaseProxy!: () => void;
    const released = new Promise<void>((resolve) => {
      releaseProxy = resolve;
    });

    const { app, calls, disconnects } = buildApp({
      onProxy: async () => {
        enteredProxy();
        await released;
        return new Response('ok', { status: 200 });
      },
    });

    const injection = app.inject({ method: 'POST', url: PROXY_URL, payload: 'SELECT 1' });
    await entered;

    expect(calls[0]!.signal.aborted).toBe(false);
    disconnects[0]!.abort();
    expect(calls[0]!.signal.aborted).toBe(true);

    releaseProxy();
    await injection;
  });

  it('reports what the hop spent in Server-Timing', async () => {
    const { app } = buildApp();

    const response = await app.inject({ method: 'POST', url: PROXY_URL, payload: 'SELECT 1' });

    expect(parseDBProxyTiming(response.headers)).toEqual(STUB_TIMING);
  });

  it('adds its own Server-Timing beside an upstream one', async () => {
    const { app } = buildApp({
      onProxy: async () =>
        new Response('ok', { status: 200, headers: { 'x-clickhouse-summary': '{}' } }),
    });

    const response = await app.inject({ method: 'POST', url: PROXY_URL, payload: 'SELECT 1' });

    // The database's own summary still arrives; the hop's header is additive.
    expect(response.headers['x-clickhouse-summary']).toBe('{}');
    expect(parseDBProxyTiming(response.headers)).toEqual(STUB_TIMING);
  });

  it('answers an empty 499 when the client is already gone', async () => {
    const { app, disconnects } = buildApp({
      // The client disconnects while upstream is being contacted, so the proxy
      // fetch rejects with an AbortError.
      onProxy: async () => {
        disconnects[0]!.abort();
        throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      },
    });

    const response = await app.inject({ method: 'POST', url: PROXY_URL, payload: 'SELECT 1' });

    expect(response.statusCode).toBe(499);
    expect(response.body).toBe('');
  });
});

describe('ClickHouse proxy status', () => {
  /** ClickHouse's response to an error. It sends 403 for both errors below, with different exception codes. */
  const clickHouseError = (code: string, message: string) =>
    new Response(`Code: ${code}. DB::Exception: ${message}`, {
      status: 403,
      headers: { 'x-clickhouse-exception-code': code },
    });

  it('answers rejected credentials with 401 and a missing grant with 403', async () => {
    const upstream: Record<string, Response> = {
      rejected: clickHouseError(
        '516',
        'mallory: Authentication failed: password is incorrect, or there is no user with such name. (AUTHENTICATION_FAILED)',
      ),
      denied: clickHouseError(
        '497',
        "reader: Not enough privileges. To execute this query, it's necessary to have the grant SELECT ON db.t. (ACCESS_DENIED)",
      ),
    };
    const responses = Object.fromEntries(
      await Promise.all(
        Object.entries(upstream).map(async ([name, response]) => {
          const { app } = buildApp({ onProxy: async () => response });
          const proxied = await app.inject({ method: 'POST', url: PROXY_URL, payload: 'SELECT 1' });
          return [
            name,
            {
              status: proxied.statusCode,
              code: proxied.headers['x-clickhouse-exception-code'],
              body: proxied.body.slice(0, 10),
            },
          ];
        }),
      ),
    );
    expect(responses).toEqual({
      rejected: { status: 401, code: '516', body: 'Code: 516.' },
      denied: { status: 403, code: '497', body: 'Code: 497.' },
    });
  });
});
