import { mkdtemp } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { context, trace } from '@opentelemetry/api';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ATTR_NOEMATA_DB_QUERY_ID } from '@noemata/telemetry/semconv';
import { drainMicrotasks } from '../../shared/testing/drain_microtasks.ts';
import { ClickHouseChannel, connectionFailureReason } from './channel.ts';

/**
 * Capture the `fetch` call `proxy()` makes to the upstream ClickHouse host.
 * Returns the mock plus a helper to read the single recorded call.
 */
function stubFetch() {
  const mock = vi.fn(
    async (_url: URL, _init: RequestInit): Promise<Response> => new Response('ok', { status: 200 }),
  );
  vi.stubGlobal('fetch', mock);
  return {
    mock,
    lastCall() {
      const call = mock.mock.calls.at(-1);
      if (!call) {
        throw new Error('fetch was not called');
      }
      const [url, init] = call;
      return { url, init };
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ClickHouseChannel.proxy', () => {
  it('forwards the abort signal and forces client-close query cancellation', async () => {
    const fetchStub = stubFetch();
    const channel = new ClickHouseChannel({
      hosts: 'http://ch.test:8123',
      coordination: 'none',
    });
    const controller = new AbortController();

    await channel
      .as({
        auth: { username: 'default', password: '' },
        database: 'default',
      })
      .request({
        method: 'POST',
        search: 'query_id=abc&readonly=2',
        headers: new Headers(),
        body: 'SELECT 1',
        readOnlyLevel: 1,
        signal: controller.signal,
      });

    const { url, init } = fetchStub.lastCall();
    // Client-close cancellation requires read-only mode because POST queries
    // are writable by default and ClickHouse cancels only read-only queries.
    expect(url.searchParams.get('cancel_http_readonly_queries_on_client_close')).toBe('1');
    // A caller-supplied `readonly` is replaced, so the browser can't lower it.
    expect(url.searchParams.getAll('readonly')).toEqual(['1']);
    // Forwarded query string is preserved.
    expect(url.searchParams.get('query_id')).toBe('abc');
    // The client-disconnect signal is threaded to the upstream fetch.
    expect(init.signal).toBe(controller.signal);
    expect(init.signal?.aborted).toBe(false);
    controller.abort();
    expect(init.signal?.aborted).toBe(true);
  });

  it('sends the configured read-only level in place of the caller-supplied one', async () => {
    const fetchStub = stubFetch();
    const channel = new ClickHouseChannel({
      hosts: 'http://ch.test:8123',
      coordination: 'none',
    });

    await channel.as({ auth: { username: 'default', password: '' }, database: 'default' }).request({
      method: 'POST',
      search: 'readonly=0',
      headers: new Headers(),
      body: 'SELECT 1',
      readOnlyLevel: 2,
      signal: new AbortController().signal,
    });

    expect(fetchStub.lastCall().url.searchParams.getAll('readonly')).toEqual(['2']);
  });

  it("injects the caller's database and basic-auth headers", async () => {
    const fetchStub = stubFetch();
    const channel = new ClickHouseChannel({
      hosts: 'http://ch.test:8123',
      coordination: 'none',
    });

    await channel
      .as({
        auth: { username: 'alice', password: 'secret' },
        database: 'mydb',
      })
      .request({
        method: 'POST',
        search: '',
        headers: new Headers(),
        body: 'SELECT 1',
        readOnlyLevel: 1,
        signal: new AbortController().signal,
      });

    const { url, init } = fetchStub.lastCall();
    expect(url.searchParams.get('database')).toBe('mydb');
    expect(url.searchParams.get('cancel_http_readonly_queries_on_client_close')).toBe('1');
    const { headers } = init;
    if (!(headers instanceof Headers)) {
      throw new Error('expected Headers');
    }
    expect(headers.get('x-clickhouse-user')).toBe('alice');
    expect(headers.get('x-clickhouse-key')).toBe('secret');
  });

  it("drops the caller's content-encoding, which no longer describes the body", async () => {
    // The app decompresses request bodies before the proxy route sees them
    // (@fastify/compress), so a forwarded `content-encoding: gzip` would tell
    // ClickHouse to gunzip plaintext — `Code: 271, CANNOT_DECOMPRESS`.
    const fetchStub = stubFetch();
    const channel = new ClickHouseChannel({
      hosts: 'http://ch.test:8123',
      coordination: 'none',
    });

    await channel
      .as({
        auth: { username: 'default', password: '' },
        database: 'default',
      })
      .request({
        method: 'POST',
        search: '',
        headers: new Headers({ 'content-encoding': 'gzip' }),
        body: 'SELECT 1',
        readOnlyLevel: 1,
        signal: new AbortController().signal,
      });

    const { init } = fetchStub.lastCall();
    const { headers } = init;
    if (!(headers instanceof Headers)) {
      throw new Error('expected Headers');
    }
    expect(headers.get('content-encoding')).toBeNull();
  });

  it.each([
    { compression: true, acceptEncoding: 'gzip', httpCompression: ['1'] },
    { compression: false, acceptEncoding: 'identity', httpCompression: [] },
  ])("replaces the caller's accept-encoding when compression is $compression", async (expected) => {
    // Chrome and Firefox advertise zstd, which undici decodes only on Node 24.
    // The relay drops `content-encoding` before streaming the response onward,
    // so it must request a coding that undici decodes on Node 22 and Node 24.
    const fetchStub = stubFetch();
    const channel = new ClickHouseChannel({
      compression: expected.compression,
      hosts: 'http://ch.test:8123',
      coordination: 'none',
    });

    await channel
      .as({
        auth: { username: 'default', password: '' },
        database: 'default',
      })
      .request({
        method: 'POST',
        search: 'enable_http_compression=1',
        headers: new Headers({ 'accept-encoding': 'gzip, deflate, br, zstd' }),
        body: 'SELECT 1',
        readOnlyLevel: 1,
        signal: new AbortController().signal,
      });

    const { url, init } = fetchStub.lastCall();
    const { headers } = init;
    if (!(headers instanceof Headers)) {
      throw new Error('expected Headers');
    }
    expect({
      compression: expected.compression,
      acceptEncoding: headers.get('accept-encoding'),
      httpCompression: url.searchParams.getAll('enable_http_compression'),
    }).toEqual(expected);
  });
});

describe('ClickHouseChannel — the driver hop', () => {
  it.each([
    { compression: undefined, acceptEncoding: 'gzip', httpCompression: '1' },
    { compression: true, acceptEncoding: 'gzip', httpCompression: '1' },
    { compression: false, acceptEncoding: undefined, httpCompression: null },
  ])('sets the driver request’s response compression to $compression', async (expected) => {
    // The driver sends no `Accept-Encoding` header unless response compression is enabled.
    const requests: { acceptEncoding: string | undefined; httpCompression: string | null }[] = [];
    const server = http.createServer((request, response) => {
      requests.push({
        acceptEncoding: request.headers['accept-encoding'],
        httpCompression: new URL(request.url ?? '/', 'http://ch.test').searchParams.get(
          'enable_http_compression',
        ),
      });
      response.writeHead(200, { 'content-type': 'application/octet-stream' });
      response.end('');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('expected a TCP address');
    }

    const channel = new ClickHouseChannel({
      ...(expected.compression === undefined ? {} : { compression: expected.compression }),
      hosts: `http://127.0.0.1:${address.port}`,
      coordination: 'none',
    });
    try {
      const connection = channel.as({
        auth: { username: 'default', password: '' },
        database: 'default',
      });
      const { stream } = await connection.exec(
        { query: 'SELECT 1\nFORMAT ArrowStream' },
        { kind: 'panel' },
        null,
      );
      // Drained so the driver does not warn about an unread response.
      for await (const _chunk of stream) {
        void _chunk;
      }
    } finally {
      await channel.close();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }

    const { compression: _compression, ...request } = expected;
    expect(requests).toEqual([request]);
  });
});

describe('ClickHouseChannel — the target is the caller s', () => {
  it('serves two databases from one channel without either leaking', async () => {
    // Channels are keyed by address, and several deployments can share one
    // ClickHouse host. If the channel held a database, whichever config opened
    // it would silently decide what every later request reads.
    const fetchStub = stubFetch();
    const channel = new ClickHouseChannel({
      hosts: 'http://ch.test:8123',
      coordination: 'none',
    });
    const auth = { username: 'default', password: '' };

    await channel.as({ auth, database: 'tenant_a' }).request({
      method: 'POST',
      search: '',
      headers: new Headers(),
      body: 'SELECT 1',
      readOnlyLevel: 1,
      signal: new AbortController().signal,
    });
    const first = fetchStub.lastCall().url.searchParams.get('database');

    await channel.as({ auth, database: 'tenant_b' }).request({
      method: 'POST',
      search: '',
      headers: new Headers(),
      body: 'SELECT 1',
      readOnlyLevel: 1,
      signal: new AbortController().signal,
    });

    expect([first, fetchStub.lastCall().url.searchParams.get('database')]).toEqual([
      'tenant_a',
      'tenant_b',
    ]);
    await channel.close();
  });

  it('uses each deployment database for its storage', () => {
    const channel = new ClickHouseChannel({
      hosts: 'http://ch.test:8123',
      coordination: 'none',
    });
    const auth = { username: 'default', password: '' };

    const connection = channel.as({ auth, database: 'default' });

    expect(
      ['noemata', 'other'].map((deployment) =>
        Reflect.get(connection.storage(deployment), 'database'),
      ),
    ).toEqual(['noemata', 'other']);
  });
});

describe('ClickHouseChannel — the coordinator of a connection', () => {
  const alice = { username: 'alice', password: 'a' };
  const instance = { username: 'instance', password: 'i' };

  it('sends KeeperMap statements with the credentials of the connection', async () => {
    const statements: { username: string | undefined; table: boolean }[] = [];
    const server = http.createServer((request, response) => {
      const body: Buffer[] = [];
      request.on('data', (chunk: Buffer) => body.push(chunk));
      request.on('end', () => {
        const credentials = (request.headers.authorization ?? '').replace(/^Basic /, '');
        statements.push({
          username: Buffer.from(credentials, 'base64').toString().split(':')[0],
          table: Buffer.concat(body).toString().includes('prod.noemata_coordination'),
        });
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end('');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('expected a TCP address');
    }
    const channel = new ClickHouseChannel({
      hosts: `http://127.0.0.1:${address.port}`,
      coordination: { clickhouse_keeper: { database: 'prod' } },
    });
    try {
      for (const auth of [alice, instance]) {
        const { coordination } = channel.as({ auth, database: 'default' });
        await coordination!.readValues(['head.json'], null);
      }
    } finally {
      await channel.close();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }

    expect(statements).toEqual([
      { username: 'alice', table: true },
      { username: 'instance', table: true },
    ]);
  });

  it('shares the local coordinator between accounts and gives a channel without coordination none', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'channel-coordination-'));
    const local = new ClickHouseChannel({
      hosts: 'http://ch.test:8123',
      coordination: { local: { directory } },
    });
    const none = new ClickHouseChannel({
      hosts: 'http://ch.test:8123',
      coordination: 'none',
    });
    try {
      const [first, second] = [alice, instance].map(
        (auth) => local.as({ auth, database: 'default' }).coordination,
      );
      expect({
        local: first !== null && first === second,
        none: none.as({ auth: alice, database: 'default' }).coordination,
      }).toEqual({ local: true, none: null });
    } finally {
      await Promise.all([local.close(), none.close()]);
    }
  });
});

describe('ClickHouseChannel.ping', () => {
  it('leaves the shared socket pool intact', async () => {
    // The ping client closes its private agent; the channel's shared agent remains open.
    const channel = new ClickHouseChannel({
      hosts: 'http://127.0.0.1:1',
      coordination: 'none',
    });
    const agentDestroyed = vi.fn();
    const [agent] = [Reflect.get(channel, 'agent') as { destroy: () => void }];
    agent.destroy = agentDestroyed;

    // 127.0.0.1:1 refuses immediately; the outcome does not matter, only that
    // `ping` ran its `finally` and closed its client.
    await channel.ping();

    expect(agentDestroyed).not.toHaveBeenCalled();
  });
});

describe('connectionFailureReason', () => {
  it('digs past the empty message a dual-stack refusal carries', () => {
    // What Node actually throws when nothing is listening on localhost: an
    // AggregateError over the IPv4 and IPv6 attempts, with no message of its own.
    const error = new AggregateError([new Error('connect ECONNREFUSED ::1:8123')], '');
    expect(connectionFailureReason(error)).toBe('connect ECONNREFUSED ::1:8123');
  });

  it('falls back when there is no message anywhere', () => {
    expect(connectionFailureReason(new Error(''))).toBe('connection failed');
  });
});

describe('ClickHouseChannel — the address budget', () => {
  /** A `fetch` stub whose relayed responses the test releases one at a time. */
  function gatedFetch() {
    const started: string[] = [];
    const gates = new Map<string, () => void>();
    const mock = vi.fn(async (_url: URL, init: RequestInit): Promise<Response> => {
      const id = String(init.body);
      started.push(id);
      await new Promise<void>((resolve) => gates.set(id, resolve));
      return new Response(`body-${id}`, { status: 200 });
    });
    vi.stubGlobal('fetch', mock);
    return {
      started,
      respond(id: string) {
        const gate = gates.get(id);
        if (!gate) {
          throw new Error(`no gated fetch for ${id}`);
        }
        gates.delete(id);
        gate();
      },
    };
  }

  const never = new AbortController().signal;

  function relay(
    channel: ClickHouseChannel,
    body: string,
    options: { signal?: AbortSignal; headers?: Headers } = {},
  ) {
    return channel
      .as({
        auth: { username: 'default', password: '' },
        database: 'default',
      })
      .request({
        method: 'POST',
        search: '',
        headers: options.headers ?? new Headers(),
        body,
        readOnlyLevel: 1,
        signal: options.signal ?? never,
      });
  }

  it('admits only up to the budget, whatever credential is asking', async () => {
    // The budget belongs to the address, so two different credentials share it —
    // the point of hanging it off the channel rather than the client.
    const gated = gatedFetch();
    const channel = new ClickHouseChannel({
      hosts: 'http://ch.test:8123',
      max_server_connections: 1,
      coordination: 'none',
    });

    const first = channel
      .as({
        auth: { username: 'alice', password: 'a' },
        database: 'default',
      })
      .request({
        method: 'POST',
        search: '',
        headers: new Headers(),
        body: 'q1',
        readOnlyLevel: 1,
        signal: never,
      });
    const second = channel
      .as({ auth: { username: 'bob', password: 'b' }, database: 'default' })
      .request({
        method: 'POST',
        search: '',
        headers: new Headers(),
        body: 'q2',
        readOnlyLevel: 1,
        signal: never,
      });

    await drainMicrotasks();
    expect(gated.started).toEqual(['q1']);

    gated.respond('q1');
    await first;
    await drainMicrotasks();
    expect(gated.started).toEqual(['q1', 'q2']);

    gated.respond('q2');
    await second;
    await channel.close();
  });

  it('never relays a request whose client disconnected while it was queued', async () => {
    const gated = gatedFetch();
    const channel = new ClickHouseChannel({
      hosts: 'http://ch.test:8123',
      max_server_connections: 1,
      coordination: 'none',
    });
    const abandoned = new AbortController();

    const first = relay(channel, 'q1');
    const queued = relay(channel, 'q2', { signal: abandoned.signal });
    await drainMicrotasks();
    abandoned.abort();

    await expect(queued).rejects.toThrow();
    expect(gated.started).toEqual(['q1']);

    gated.respond('q1');
    await first;
    await channel.close();
  });

  it('honours the kind the browser declared, so a keystroke lookup skips the queue', async () => {
    const gated = gatedFetch();
    const channel = new ClickHouseChannel({
      hosts: 'http://ch.test:8123',
      max_server_connections: 1,
      coordination: 'none',
    });

    const held = relay(channel, 'q1');
    await drainMicrotasks();
    // The budget is spent, so a second panel query waits — but an autocomplete
    // lookup, which the browser's channel labelled on the way out, does not.
    const waiting = relay(channel, 'q2');
    const typing = relay(channel, 'q3', {
      headers: new Headers({ 'x-noemata-query-kind': 'autocomplete' }),
    });
    await drainMicrotasks();
    expect(gated.started).toEqual(['q1', 'q3']);

    gated.respond('q3');
    await typing;
    gated.respond('q1');
    await held;
    await drainMicrotasks();
    gated.respond('q2');
    await waiting;
    await channel.close();
  });

  it('falls back to a panel when the declared kind is not one we know', async () => {
    const gated = gatedFetch();
    const channel = new ClickHouseChannel({
      hosts: 'http://ch.test:8123',
      max_server_connections: 1,
      coordination: 'none',
    });

    const held = relay(channel, 'q1');
    await drainMicrotasks();
    // `constructor` reaches the policy table through the prototype chain, so an
    // unguarded lookup would class it as neither queued nor exempt.
    const claimed = relay(channel, 'q2', {
      headers: new Headers({ 'x-noemata-query-kind': 'constructor' }),
    });
    await drainMicrotasks();
    expect(gated.started).toEqual(['q1']);

    gated.respond('q1');
    await held;
    await drainMicrotasks();
    gated.respond('q2');
    await claimed;
    await channel.close();
  });

  it('relays without a budget when none is configured', async () => {
    const gated = gatedFetch();
    const channel = new ClickHouseChannel({
      hosts: 'http://ch.test:8123',
      coordination: 'none',
    });

    const all = ['q1', 'q2', 'q3'].map((body) => relay(channel, body));
    await drainMicrotasks();
    expect(gated.started).toEqual(['q1', 'q2', 'q3']);

    for (const body of ['q1', 'q2', 'q3']) {
      gated.respond(body);
    }
    await Promise.all(all);
    await channel.close();
  });
});

describe('ClickHouseChannel.proxy — query id on the relay span', () => {
  let exporter: InMemorySpanExporter;

  beforeEach(() => {
    exporter = new InMemorySpanExporter();
    trace.setGlobalTracerProvider(
      new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] }),
    );
  });

  afterEach(() => {
    trace.disable();
    context.disable();
  });

  it('carries the id the browser chose, which names the relayed statement in query_log', async () => {
    stubFetch();
    const channel = new ClickHouseChannel({
      hosts: 'http://ch.test:8123',
      coordination: 'none',
    });

    await channel
      .as({
        auth: { username: 'default', password: '' },
        database: 'default',
      })
      .request({
        method: 'POST',
        search: 'query_id=abc',
        headers: new Headers(),
        body: 'SELECT 1',
        readOnlyLevel: 1,
        signal: new AbortController().signal,
      });

    const [span] = exporter.getFinishedSpans().filter((s) => s.name === 'clickhouse.proxy');
    expect(span.attributes[ATTR_NOEMATA_DB_QUERY_ID]).toBe('abc');
  });
});
