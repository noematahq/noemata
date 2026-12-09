import { describe, expect, it, vi } from 'vitest';
import { clickhouseFetchInsertClient } from './fetch_client.ts';

function fakeFetch(response: Partial<Response> = {}): typeof fetch & { calls: RequestInit[] } {
  const calls: RequestInit[] = [];
  const fn = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    calls.push({ ...init, url: input.toString() } as RequestInit & { url: string });
    return new Response('', { status: 200, ...response });
  }) as typeof fetch & { calls: RequestInit[] };
  fn.calls = calls;
  return fn;
}

describe('clickhouseFetchInsertClient', () => {
  it('builds an INSERT query and POSTs the body bytes', async () => {
    const fetchFn = fakeFetch();
    const client = clickhouseFetchInsertClient({
      url: 'http://localhost:8123',
      fetch: fetchFn,
    });
    const data = new Uint8Array([1, 2, 3, 4]);
    await client.insert({
      table: 'otel.otel_traces',
      format: 'RowBinaryWithNamesAndTypes',
      data,
    });
    expect(fetchFn.calls).toHaveLength(1);
    const call = fetchFn.calls[0] as RequestInit & { url: string };
    expect(call.method).toBe('POST');
    expect(call.url).toContain('http://localhost:8123/');
    expect(call.url).toContain(
      'query=INSERT+INTO+otel.otel_traces+FORMAT+RowBinaryWithNamesAndTypes',
    );
    expect(new Uint8Array(call.body as ArrayBuffer)).toEqual(data);
    expect((call.headers as Record<string, string>)['Content-Type']).toBe(
      'application/octet-stream',
    );
  });

  it('attaches Basic auth when username/password provided', async () => {
    const fetchFn = fakeFetch();
    const client = clickhouseFetchInsertClient({
      url: 'http://localhost:8123',
      username: 'admin',
      password: 'secret',
      fetch: fetchFn,
    });
    await client.insert({ table: 'db.t', format: 'X', data: new Uint8Array() });
    const headers = fetchFn.calls[0].headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Basic ${btoa('admin:secret')}`);
  });

  it('forwards per-insert settings into the URL search params', async () => {
    const fetchFn = fakeFetch();
    const client = clickhouseFetchInsertClient({
      url: 'http://localhost:8123',
      fetch: fetchFn,
    });
    await client.insert({
      table: 'db.t',
      format: 'RowBinaryWithNamesAndTypes',
      data: new Uint8Array(),
      settings: { input_format_with_types_use_header: '0' },
    });
    const url = (fetchFn.calls[0] as RequestInit & { url: string }).url;
    expect(url).toContain('input_format_with_types_use_header=0');
  });

  it('merges searchParams into the URL', async () => {
    const fetchFn = fakeFetch();
    const client = clickhouseFetchInsertClient({
      url: 'http://localhost:8123',
      searchParams: { async_insert: '1', wait_for_async_insert: '0' },
      fetch: fetchFn,
    });
    await client.insert({ table: 'db.t', format: 'X', data: new Uint8Array() });
    const url = (fetchFn.calls[0] as RequestInit & { url: string }).url;
    expect(url).toContain('async_insert=1');
    expect(url).toContain('wait_for_async_insert=0');
  });

  it('throws on non-2xx with the response body in the error message', async () => {
    const fetchFn = vi.fn(
      async () =>
        new Response('Code: 60. Unknown table', { status: 400, statusText: 'Bad Request' }),
    ) as unknown as typeof fetch;
    const client = clickhouseFetchInsertClient({ url: 'http://localhost:8123', fetch: fetchFn });
    await expect(
      client.insert({ table: 'db.t', format: 'X', data: new Uint8Array() }),
    ).rejects.toThrow(/400 Bad Request.*Unknown table/);
  });

  it('strips a trailing slash from the base URL', async () => {
    const fetchFn = fakeFetch();
    const client = clickhouseFetchInsertClient({
      url: 'http://localhost:8123/',
      fetch: fetchFn,
    });
    await client.insert({ table: 'db.t', format: 'X', data: new Uint8Array() });
    const url = (fetchFn.calls[0] as RequestInit & { url: string }).url;
    expect(url.startsWith('http://localhost:8123/?')).toBe(true);
  });
});
