import type { DataFormat } from '@clickhouse/client-web';
import type { DBWork } from '@noemata/std/db_work.ts';
import { dbStatementTags } from '@noemata/telemetry';
import type {
  ClickHouseDispatch,
  ClickHouseQuerySettings,
  ClickHouseStatement,
  ClickHouseStreamResponse,
} from './clickhouse_dispatch.ts';
import type { ClickHouseByteStream } from './collect_stream_bytes.ts';
import { governed, type RequestLimiter } from './request_limiter.ts';

/** The parameters a dispatch passes to the driver's `exec`. */
interface DispatchExecParams {
  query: string;
  query_params?: Record<string, unknown>;
  query_id: string;
  clickhouse_settings: ClickHouseQuerySettings;
  abort_signal?: AbortSignal;
  http_headers: Record<string, string>;
}

/**
 * The two driver calls a dispatch makes, which `@clickhouse/client` and
 * `@clickhouse/client-web` both satisfy. Each package bundles its own copy of
 * the shared client types, and their settings types reference distinct
 * `SettingsMap` classes, so the parameters use a plain settings record, which
 * both accept.
 */
export interface DispatchClient<Stream> {
  query(
    params: DispatchExecParams & { format?: DataFormat },
  ): Promise<{ json(): Promise<unknown> }>;
  exec(params: DispatchExecParams): Promise<{
    stream: Stream;
    query_id: string;
    response_headers: Record<string, string | string[] | undefined>;
  }>;
}

/** Dispatches ClickHouse statements through a client and an optional request limiter. */
export class ClickHouseClientDispatch<
  Stream extends ClickHouseByteStream = ClickHouseByteStream,
> implements ClickHouseDispatch {
  private readonly client: DispatchClient<Stream>;
  /** Request limiter; `undefined` disables concurrency limiting. */
  private readonly limiter: RequestLimiter | undefined;

  constructor(client: DispatchClient<Stream>, limiter: RequestLimiter | undefined) {
    this.client = client;
    this.limiter = limiter;
  }

  async query<TRow>(
    statement: ClickHouseStatement & { format?: DataFormat },
    work: DBWork,
    signal: AbortSignal | null,
  ): Promise<TRow[]> {
    // The permit covers reading the body too: `query` resolves on headers, and
    // the rows are still on the wire until `json()` settles.
    return governed(
      this.limiter,
      async () => {
        const result = await this.client.query({
          ...driverParams(statement, work, signal),
          format: statement.format,
        });
        return (await result.json()) as TRow[];
      },
      { signal, work },
    );
  }

  async exec(
    statement: ClickHouseStatement,
    work: DBWork,
    signal: AbortSignal | null,
  ): Promise<ClickHouseStreamResponse & { stream: Stream }> {
    const params = driverParams(statement, work, signal);
    // Released once the response head arrives, not once the body drains: the
    // stream is consumed by the caller, outside this call, and a permit tied to
    // an iterator nobody finishes would never come back. Time-to-first-byte is
    // where a ClickHouse query spends most of itself anyway.
    const result = await governed(this.limiter, () => this.client.exec(params), {
      signal,
      work,
    });
    return {
      stream: result.stream,
      query_id: result.query_id,
      response_headers: result.response_headers,
      request_headers: params.http_headers,
    };
  }
}

/** The statement as the driver takes it, with the per-call tags ({@link dbStatementTags}). */
function driverParams(
  statement: ClickHouseStatement,
  work: DBWork,
  signal: AbortSignal | null,
): DispatchExecParams {
  const tags = dbStatementTags(work);
  return {
    query: statement.query,
    query_params: statement.query_params,
    query_id: tags.queryId,
    clickhouse_settings: { ...statement.clickhouse_settings, log_comment: tags.logComment },
    // The driver's own option is optional; `null` is our "no lifetime".
    ...(signal ? { abort_signal: signal } : {}),
    http_headers: tags.headers,
  };
}
