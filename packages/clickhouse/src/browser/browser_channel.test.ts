import { afterEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '@clickhouse/client-web';
import { DEFAULT_CLICKHOUSE_REQUEST_TIMEOUT_S } from '@noemata/app-config/config/db/db_config.ts';
import { createBrowserDBChannel } from './browser_channel.ts';

/** The global `fetch` at call time, so a stub installed by a test receives the requests. */
const globalFetch: typeof fetch = (input, init) => fetch(input, init);

describe('createBrowserDBChannel', () => {
  it('points the tab at the server proxy, not at ClickHouse', () => {
    const channel = createBrowserDBChannel(
      { clickhouse: { database: 'noemata', readonly: 1, cluster: 'default' } },
      'https://noemata.example:8443',
      globalFetch,
    );
    expect(channel.url.toString()).toBe(
      'https://noemata.example:8443/internal/db/clickhouse/_proxy',
    );
    expect(channel.requestTimeoutSeconds).toBe(DEFAULT_CLICKHOUSE_REQUEST_TIMEOUT_S);
  });

  it('takes the deployment s request timeout when it sets one', () => {
    const channel = createBrowserDBChannel(
      { clickhouse: { database: 'noemata', readonly: 1, cluster: 'default', request_timeout: 15 } },
      'http://localhost:3210',
      globalFetch,
    );
    expect(channel.requestTimeoutSeconds).toBe(15);
  });

  it('rejects a deployment it has no client for', () => {
    expect(() =>
      createBrowserDBChannel({ postgres: {} } as never, 'http://localhost:3210', globalFetch),
    ).toThrow(/Unsupported deployment type/);
  });
});

describe('the tab s credentials', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /**
   * Captures what the driver hands the transport, which is exactly what would
   * go on the wire.
   */
  function stubFetch(): () => Array<Headers> {
    const calls: Array<Headers> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
        calls.push(new Headers(init?.headers));
        return Promise.resolve(
          new Response('{"meta":[],"data":[],"rows":0}\n', {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }),
    );
    return () => calls;
  }

  it('leaves user identification to the session cookie', async () => {
    const calls = stubFetch();
    const channel = createBrowserDBChannel(
      { clickhouse: { database: 'noemata', readonly: 1, cluster: 'default' } },
      'http://localhost:3210',
      globalFetch,
    );

    await channel.dispatch.query({ query: 'SELECT 1', format: 'JSON' }, { kind: 'panel' }, null);

    expect(calls().map((headers) => headers.get('authorization'))).toEqual([null]);
  });

  /** The driver adds a default Basic header, which takes precedence over the session cookie. */
  it('is a header the driver would otherwise invent', async () => {
    const calls = stubFetch();
    const client = createClient({ url: 'http://localhost:3210' });

    await client.query({ query: 'SELECT 1', format: 'JSON' });

    const header = calls()[0]?.get('authorization');
    expect(header).toBe('Basic ZGVmYXVsdDo=');
    expect(atob(header!.slice('Basic '.length))).toBe('default:');
  });
});
