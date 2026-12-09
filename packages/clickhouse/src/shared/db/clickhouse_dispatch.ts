import type { DataFormat } from '@clickhouse/client-web';
import type { DBWork } from '@noemata/std/db_work.ts';
import type { ClickHouseByteStream } from './collect_stream_bytes.ts';

/** ClickHouse settings sent with a request (`max_threads`, `max_execution_time`, …). */
export type ClickHouseQuerySettings = Record<string, string | number | boolean | undefined>;

/** A statement to send, and the driver options that go with it. */
export interface ClickHouseStatement {
  query: string;
  query_params?: Record<string, unknown>;
  clickhouse_settings?: ClickHouseQuerySettings;
}

/** A streamed response body, plus the transport facts worth recording about it. */
export interface ClickHouseStreamResponse {
  /**
   * Either shape a driver hands back, kept as a union rather than narrowed to
   * one: Safari does not implement `ReadableStream`'s async iterator, so a
   * browser stream is not an `AsyncIterable` and claiming otherwise would only
   * move the failure to runtime. `collectStreamBytes` reads both.
   */
  stream: ClickHouseByteStream;
  query_id: string;
  response_headers: Record<string, string | string[] | undefined>;
  /** Headers the dispatch sent, for `Table.source` provenance. */
  request_headers: Record<string, string>;
}

/**
 * A route by which statements reach ClickHouse — the whole of what a
 * {@link DBEngine} needs from one.
 *
 * Every call declares its {@link DBWork}, because the route is shared and
 * therefore has to schedule: an implementation backed by a channel spends the
 * address's budget here (see `RequestLimiter`), and an unbounded one ignores it.
 * That is the difference between this and holding a driver client directly —
 * a client can only be asked to send, never asked to wait.
 *
 * `signal` is the statement's lifetime, `null` only where there genuinely is
 * none (a one-shot CLI command).
 */
export interface ClickHouseDispatch {
  /** Rows from a row-oriented format — the driver's `query`. */
  query<TRow>(
    statement: ClickHouseStatement & { format?: DataFormat },
    work: DBWork,
    signal: AbortSignal | null,
  ): Promise<TRow[]>;
  /**
   * The raw response stream, for a statement that names its own `FORMAT` (the
   * driver's `query` cannot return `ArrowStream`) or returns no rows at all.
   */
  exec(
    statement: ClickHouseStatement,
    work: DBWork,
    signal: AbortSignal | null,
  ): Promise<ClickHouseStreamResponse>;
}
