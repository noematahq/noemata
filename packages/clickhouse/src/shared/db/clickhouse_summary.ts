import type { DBServerSummary } from '@noemata/telemetry';

/** Parsed subset of a ClickHouse `X-ClickHouse-Summary` header. */
export type ClickHouseSummary = DBServerSummary;

/**
 * Parse the `X-ClickHouse-Summary` header (a JSON object of stringified
 * counters) into the scan, write and result stats worth stamping on the span.
 * Header lookup is case-insensitive; missing or malformed → `undefined`.
 *
 * For a streamed `SELECT` the header is sent before the body, so its counters
 * describe progress at that moment; for an `INSERT` or a buffered result they
 * are final.
 */
export function parseClickHouseSummary(
  headers: Readonly<Record<string, string | string[] | undefined>> | undefined,
): ClickHouseSummary | undefined {
  if (!headers) {
    return undefined;
  }
  const key = Object.keys(headers).find((k) => k.toLowerCase() === 'x-clickhouse-summary');
  const raw = key ? headers[key] : undefined;
  const text = Array.isArray(raw) ? raw[0] : raw;
  if (!text) {
    return undefined;
  }
  let fields: Record<string, string>;
  try {
    fields = JSON.parse(text) as Record<string, string>;
  } catch {
    return undefined;
  }
  const num = (v: string | undefined): number | undefined => {
    if (v === undefined || v === '') {
      return undefined;
    }
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  };
  const elapsedNs = num(fields.elapsed_ns);
  const summary: ClickHouseSummary = {
    ...(num(fields.read_rows) !== undefined && { readRows: num(fields.read_rows) }),
    ...(num(fields.read_bytes) !== undefined && { readBytes: num(fields.read_bytes) }),
    ...(num(fields.written_rows) !== undefined && { writtenRows: num(fields.written_rows) }),
    ...(num(fields.written_bytes) !== undefined && { writtenBytes: num(fields.written_bytes) }),
    ...(num(fields.total_rows_to_read) !== undefined && {
      totalRowsToRead: num(fields.total_rows_to_read),
    }),
    ...(num(fields.result_rows) !== undefined && { resultRows: num(fields.result_rows) }),
    ...(num(fields.result_bytes) !== undefined && { resultBytes: num(fields.result_bytes) }),
    ...(elapsedNs !== undefined && { serverElapsedS: elapsedNs / 1e9 }),
    ...(num(fields.memory_usage) !== undefined && { memoryUsage: num(fields.memory_usage) }),
  };
  return Object.keys(summary).length > 0 ? summary : undefined;
}
