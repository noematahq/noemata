import type { DataFormat } from '@clickhouse/client-web';

/**
 * A single ClickHouse request in the canonical shape the query cache keys
 * on and every executor (JSON via `client.query`, Arrow via `client.exec`,
 * external-tables via multipart HTTP) consumes.
 *
 * `signal` is required — every request carries cancellation — but it is
 * dropped from the cache key: identical requests with different signals
 * share one in-flight call, and the underlying request is only aborted
 * once the last subscriber unsubscribes. See {@link QueryCache}.
 */
export interface ClickHouseRequest {
  /** Bound SQL text (identifiers already inlined). */
  query?: string;
  /** Residual, non-identifier query parameters. */
  query_params?: Record<string, unknown>;
  /** Driver settings, forwarded verbatim as `clickhouse_settings`. */
  clickhouse_settings?: Record<string, string | number | boolean | undefined>;
  /**
   * Result format for the JSON path. Omitted for the Arrow `exec` path,
   * which appends `FORMAT ArrowStream` to {@link query} instead.
   */
  format?: DataFormat;
  /** Cancellation signal. Required; excluded from the cache key. */
  signal: AbortSignal;
}
