import type { InsertClient } from './client.ts';

export interface FetchInsertClientOptions {
  /** Base URL of the ClickHouse HTTP endpoint, e.g. `"http://localhost:8123"`. */
  url: string;
  username?: string;
  password?: string;
  /** Extra headers (e.g. auth bearer tokens, ClickHouse-Cloud-specific). */
  headers?: Record<string, string>;
  /** Extra query-string params (e.g. `async_insert: "1"`). */
  searchParams?: Record<string, string>;
  /** Override the fetch implementation (defaults to the global). Useful for testing. */
  fetch?: typeof fetch;
}

/**
 * Direct HTTP adapter — works in Node 18+ and browsers without
 * depending on `@clickhouse/client` or `@clickhouse/client-web`.
 *
 * The browser client deliberately blocks `ReadableStream` and custom
 * `exec` values in its typed API, so for RowBinary we go straight at
 * the ClickHouse HTTP endpoint. The server can use the same adapter or
 * wrap an existing `@clickhouse/client` instance — both paths land here.
 */
export function clickhouseFetchInsertClient(options: FetchInsertClientOptions): InsertClient {
  const fetchImpl = options.fetch ?? fetch;
  const baseUrl = options.url.replace(/\/$/, '');
  const authHeader =
    options.username !== undefined || options.password !== undefined
      ? `Basic ${btoa(`${options.username ?? 'default'}:${options.password ?? ''}`)}`
      : undefined;

  return {
    async insert({ table, format, data, settings }) {
      const params = new URLSearchParams({
        query: `INSERT INTO ${table} FORMAT ${format}`,
        ...settings,
        ...options.searchParams,
      });
      const buffer = new ArrayBuffer(data.byteLength);
      new Uint8Array(buffer).set(data);
      const response = await fetchImpl(`${baseUrl}/?${params.toString()}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          ...(authHeader === undefined ? {} : { Authorization: authHeader }),
          ...options.headers,
        },
        body: buffer,
      });
      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        throw new Error(
          `ClickHouse insert failed: ${response.status} ${response.statusText}${detail ? ` — ${detail}` : ''}`,
        );
      }
    },
  };
}
