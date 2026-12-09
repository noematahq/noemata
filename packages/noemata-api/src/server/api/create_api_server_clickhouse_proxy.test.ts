import { connect, constants } from 'node:http2';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CLICKHOUSE_PROXY_PATH } from '@noemata/specs/api/db/clickhouse_proxy_specs.ts';
import { createSelfSignedCertificate } from '../testing/self_signed_certificate.ts';
import {
  startStubClickHouse,
  type HeldQuery,
  type StubClickHouse,
} from '../testing/stub_clickhouse.ts';
import { BASIC_AUTH, createTestAPIServer, type TestAPIServer } from '../testing/test_api_server.ts';
import type { TLSCertificate } from '../tls.ts';

/**
 * The ClickHouse pass-through lives in its own encapsulated scope so it can read
 * every body as raw bytes. That only holds if the scope is registered where it
 * inherits authentication, and only pays off if the rest of the API keeps its
 * own parsers — neither of which is visible to a test that registers the plugin
 * on its own, so both are covered here against the real server.
 */
describe('createAPIServer ClickHouse proxy', () => {
  let clickhouse: StubClickHouse;
  let server: TestAPIServer | undefined;

  async function buildServer(options: { http2?: TLSCertificate } = {}): Promise<TestAPIServer> {
    server = await createTestAPIServer({ clickhouseUrl: clickhouse.url, ...options });
    return server;
  }

  beforeEach(async () => {
    clickhouse = await startStubClickHouse();
  });

  afterEach(async () => {
    await server?.dispose();
    server = undefined;
    await clickhouse.close();
  });

  it('forwards a JSON-typed body to ClickHouse untouched', async () => {
    const { app } = await buildServer();
    const payload = '{"query":"SELECT 1"}';

    const response = await app.inject({
      method: 'POST',
      url: '/internal/db/clickhouse/_proxy?query=SELECT+1',
      headers: { 'content-type': 'application/json', authorization: BASIC_AUTH },
      payload,
    });

    expect(response.statusCode).toBe(200);
    expect(clickhouse.requests.map((request) => request.body.toString())).toEqual([payload]);
  });

  it('forwards only allowlisted client headers, never the session cookie', async () => {
    const { app } = await buildServer();

    const response = await app.inject({
      method: 'POST',
      url: '/internal/db/clickhouse/_proxy?query=SELECT+1',
      headers: {
        'content-type': 'application/json',
        authorization: BASIC_AUTH,
        cookie: 'noemata_session=super-secret',
        traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01',
        'x-noemata-query-kind': 'panel',
        'user-agent': 'test-agent',
        'x-forwarded-for': '203.0.113.7',
      },
      payload: '{"query":"SELECT 1"}',
    });

    expect(response.statusCode).toBe(200);
    const [upstream] = clickhouse.requests;
    expect(upstream).toBeDefined();
    expect({
      'content-type': upstream!.headers['content-type'],
      traceparent: upstream!.headers['traceparent'],
      'x-noemata-query-kind': upstream!.headers['x-noemata-query-kind'],
      cookie: upstream!.headers['cookie'],
      // The relay replaces the caller's `test-agent` with Noemata's user agent.
      'user-agent': upstream!.headers['user-agent'],
      'x-forwarded-for': upstream!.headers['x-forwarded-for'],
    }).toEqual({
      'content-type': 'application/json',
      traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01',
      'x-noemata-query-kind': 'panel',
      cookie: undefined,
      'user-agent': 'noemata',
      'x-forwarded-for': undefined,
    });
  });

  it('still parses JSON on the API routes around it', async () => {
    // A sibling in the same authenticated subtree, and the proof that the
    // proxy's raw-bytes parser stayed encapsulated: the listing route validates
    // its decoded body, so an unparsed body would answer 400.
    const { app } = await buildServer();
    const headers = { authorization: BASIC_AUTH };
    const context = await app.inject({ method: 'GET', url: '/internal/auth/context', headers });
    const [layer] = context.json().file_layers;

    const response = await app.inject({
      method: 'POST',
      url: '/internal/working_directory/layers/list',
      headers: { ...headers, 'content-type': 'application/json' },
      payload: JSON.stringify({
        layer: layer.id,
        scope: { patterns: ['**'], exclude: [] },
        known: null,
        revision: 'latest',
      }),
    });

    expect(response.statusCode).toBe(200);
  });

  describe('cancellation over a real connection', () => {
    let tls: TLSCertificate;

    beforeAll(() => {
      tls = createSelfSignedCertificate();
    });

    /** What ClickHouse would run for seconds; the stub holds it until the connection closes. */
    const SLOW_QUERY = 'SELECT sum(number) FROM numbers_mt(1e12)';

    /** Sends the slow query over HTTP/1.1 and aborts the request once `held` reaches ClickHouse. */
    async function disconnectOverHTTP1(port: number, held: HeldQuery) {
      const controller = new AbortController();
      const response = fetch(`http://127.0.0.1:${port}${CLICKHOUSE_PROXY_PATH}`, {
        method: 'POST',
        headers: { authorization: BASIC_AUTH, 'content-type': 'text/plain' },
        body: SLOW_QUERY,
        signal: controller.signal,
      });
      await held.received;
      controller.abort();
      await expect(response).rejects.toThrow(expect.objectContaining({ name: 'AbortError' }));
    }

    /** Sends the slow query over HTTP/2 and resets the stream once `held` reaches ClickHouse. */
    async function disconnectOverHTTP2(port: number, held: HeldQuery) {
      const session = connect(`https://127.0.0.1:${port}`, { rejectUnauthorized: false });
      try {
        const stream = session.request({
          ':method': 'POST',
          ':path': CLICKHOUSE_PROXY_PATH,
          authorization: BASIC_AUTH,
          'content-type': 'text/plain',
        });
        stream.end(SLOW_QUERY);
        await held.received;
        stream.close(constants.NGHTTP2_CANCEL);
        await new Promise((resolve) => stream.on('close', resolve));
      } finally {
        session.destroy();
      }
    }

    it('cancels the ClickHouse query when an HTTP/1.1 client disconnects', async () => {
      const port = await (await buildServer()).listen();
      const held = clickhouse.holdNextQuery();

      await disconnectOverHTTP1(port, held);

      await held.abandoned;
    });

    it('cancels the ClickHouse query when an HTTP/2 client resets its stream', async () => {
      const port = await (await buildServer({ http2: tls })).listen();
      const held = clickhouse.holdNextQuery();

      await disconnectOverHTTP2(port, held);

      await held.abandoned;
    });
  });
});
