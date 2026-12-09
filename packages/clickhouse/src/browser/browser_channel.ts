import { createClient, type ClickHouseClient } from '@clickhouse/client-web';
import { CLICKHOUSE_PROXY_PATH } from '@noemata/specs/api/db/clickhouse_proxy_specs.ts';
import type { AuthContextResponse } from '@noemata/specs/api/internal/auth/context.ts';
import { DEFAULT_CLICKHOUSE_REQUEST_TIMEOUT_S } from '@noemata/app-config/config/db/db_config.ts';
import { ClickHouseClientDispatch } from '../shared/db/client_dispatch.ts';
import { createRequestLimiter } from '../shared/db/request_limiter.ts';

/** Removes the driver's default Basic Authorization header from browser requests. */
function withoutCredentials(transport: typeof fetch): typeof fetch {
  return (input, init) => {
    const headers = new Headers(init?.headers);
    headers.delete('authorization');
    return transport(input, { ...init, headers });
  };
}

/** ClickHouse proxy channel shared by database engines in one browser tab. */
export class ClickHouseBrowserChannel {
  /** Server proxy endpoint used by this tab. */
  public readonly url: URL;
  public readonly dispatch: ClickHouseClientDispatch<ReadableStream<Uint8Array>>;
  /** Client request timeout, also used for ClickHouse `max_execution_time`. */
  public readonly requestTimeoutSeconds: number;
  /** Sends the tab's requests to the proxy, without the driver's `Authorization` header. */
  public readonly fetch: typeof fetch;
  private readonly client: ClickHouseClient;

  constructor(options: {
    url: URL;
    requestTimeoutSeconds: number;
    /** Maximum concurrent requests; `undefined` disables the limit. */
    maxConnections: number | undefined;
    /** Sends the requests to the proxy. */
    fetch: typeof fetch;
  }) {
    this.url = options.url;
    this.requestTimeoutSeconds = options.requestTimeoutSeconds;
    this.fetch = withoutCredentials(options.fetch);
    this.client = createClient({
      url: options.url.origin,
      pathname: options.url.pathname,
      // The web client sets `fetch({ keepalive: true })` by default, which
      // imposes a 64 KiB cumulative request-body cap across all in-flight
      // keepalive fetches per origin. ArrowStream queries with multi-KB SQL
      // bodies blow past that under concurrency, causing `TypeError: Failed
      // to fetch` for queued requests.
      keep_alive: { enabled: false },
      // Client-side deadline: after this the client aborts the fetch (raising
      // the generic "Timeout error."), which the proxy forwards upstream to
      // cancel the query. The library expects milliseconds.
      request_timeout: options.requestTimeoutSeconds * 1000,
      fetch: this.fetch,
    });
    this.dispatch = new ClickHouseClientDispatch(
      this.client,
      options.maxConnections === undefined
        ? undefined
        : createRequestLimiter(options.maxConnections),
    );
  }

  async close(): Promise<void> {
    await this.client.close();
  }
}

/** Creates a browser channel for the ClickHouse proxy using the supplied transport. */
export function createBrowserDBChannel(
  deployment: AuthContextResponse['deployment'],
  origin: string,
  transport: typeof fetch,
): ClickHouseBrowserChannel {
  if (!('clickhouse' in deployment)) {
    throw new Error(`Unsupported deployment type: ${JSON.stringify(Object.keys(deployment))}`);
  }
  const url = new URL(origin);
  url.pathname = CLICKHOUSE_PROXY_PATH;
  return new ClickHouseBrowserChannel({
    url,
    requestTimeoutSeconds:
      deployment.clickhouse.request_timeout ?? DEFAULT_CLICKHOUSE_REQUEST_TIMEOUT_S,
    maxConnections: deployment.clickhouse.max_client_connections,
    fetch: transport,
  });
}
