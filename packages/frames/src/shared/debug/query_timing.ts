import type { RunQuery } from './frame_run_telemetry.ts';

/** Query wall time and its five component durations in milliseconds. */
export interface QueryTiming {
  /** Wall time of the whole query, from the client's request to its result. */
  totalMs: number;
  /**
   * Time the client waited for a permit on its own limiter
   * ({@link RunQuery.queueWaitMs}). Zero when the request was dispatched
   * without waiting, and in every deployment that sets no
   * `max_client_connections`.
   */
  clientQueueMs: number;
  /**
   * Time the relayed request waited for a permit on the server's limiter
   * ({@link RunQuery.proxyQueueWaitMs}). Zero when it was dispatched without
   * waiting, and for a query that did not pass through Noemata's proxy.
   */
  serverQueueMs: number;
  /**
   * Time the database reported executing the statement
   * ({@link RunQuery.serverElapsedMs}). Zero for a read the database never
   * ran: a cache hit, or a read that joined an execution in flight. Neither
   * carries a server summary of its own.
   */
  databaseMs: number;
  /**
   * The server's own time on the request, outside the database's execution of
   * it: the proxy's upstream request ({@link RunQuery.proxyUpstreamMs}) less
   * {@link databaseMs}. Zero when the proxy reported no timing. Also zero when
   * the database reported at least as much time as the whole upstream request
   * took, which happens when it sends its summary with the last chunk of a
   * streamed result.
   */
  serverMs: number;
  /**
   * What the four measured phases leave over: the client's own time and the
   * wire to the server — compiling the statement, the request and response in
   * transit, and decoding the result. This phase is not one contiguous stretch
   * of the query, since it covers both ends of the round trip.
   */
  clientMs: number;
}

/** Divides query wall time among queue waits, database execution, proxy work, and client work. */
export function queryTiming(query: RunQuery): QueryTiming {
  const totalMs = query.end - query.start;
  const clientQueueMs = capped(query.queueWaitMs, totalMs);
  const serverQueueMs = capped(query.proxyQueueWaitMs, totalMs - clientQueueMs);
  const remaining = totalMs - clientQueueMs - serverQueueMs;
  const databaseMs = capped(query.serverElapsedMs, remaining);
  // The proxy times its whole upstream request, so subtracting the database's
  // own time leaves what the relay around it cost.
  const serverMs = capped((query.proxyUpstreamMs ?? 0) - databaseMs, remaining - databaseMs);
  return {
    totalMs,
    clientQueueMs,
    serverQueueMs,
    databaseMs,
    serverMs,
    clientMs: remaining - databaseMs - serverMs,
  };
}

/** Clamp a reported phase to the time the phases before it left, and to zero. */
function capped(reportedMs: number | undefined, budgetMs: number): number {
  return Math.max(Math.min(reportedMs ?? 0, budgetMs), 0);
}
