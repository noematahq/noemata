import { ClickHouseServerError } from '../clickhouse_errors.ts';
import { checkAborted } from './chdb_abort.ts';
import type { ChDBSessionHandle } from './chdb_session_registry.ts';

/**
 * Run a query whose output is ArrowStream IPC and return the raw bytes.
 *
 * Uses chDB's async binding (`queryAsync`), whose result carries the
 * bytes in memory — so binary output no longer has to round-trip through
 * an `INTO OUTFILE '…'` tmp file (the sync `query()` path returns a string
 * and truncates at NUL bytes).
 *
 * `format: 'ArrowStream'` requests raw Arrow IPC — not chDB's `'arrow'`
 * alias. Callers render `ARROW_STREAM_SETTINGS` into the SQL, so the bytes are
 * unframed Arrow exactly as over HTTP; without those settings chDB applies its
 * `lz4_frame` default and Flechette cannot read the result.
 *
 * `signal` is handed to the binding so an abort can cancel the query in
 * flight, and re-checked around it so cancellation is honored either way:
 * chDB's own signal handling is opaque to us, and an aborted query would
 * otherwise reject with a message {@link ClickHouseServerError.parse} reads as a
 * ClickHouse error rather than an `AbortError`.
 */
export async function runChDBArrowQuery(
  handle: ChDBSessionHandle,
  sql: string,
  signal: AbortSignal | null,
): Promise<Buffer> {
  try {
    // chDB's binding takes an optional signal, so `null` converts back here —
    // the one spot the shim's spelling meets the third-party one.
    const result = await handle.session.queryAsync(sql, {
      format: 'ArrowStream',
      signal: signal ?? undefined,
    });
    checkAborted(signal);
    return Buffer.from(result.bytes());
  } catch (error) {
    checkAborted(signal);
    const message = error instanceof Error ? error.message : String(error);
    throw ClickHouseServerError.parse(message) ?? new Error(message, { cause: error });
  }
}
