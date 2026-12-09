import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';
import { collectStreamBytes } from '../collect_stream_bytes.ts';

/**
 * How the resource installer reaches ClickHouse: the statements run with the
 * credentials of whoever installs, without the engine's read-only settings.
 */
export interface ResourceSQL {
  /** The rows of a `SELECT` or `SHOW`, parsed from `JSONEachRow`. */
  query<T>(sql: string, parameters: Record<string, unknown>, signal: AbortSignal): Promise<T[]>;
  /** Runs a statement that returns no rows. */
  command(sql: string, signal: AbortSignal): Promise<void>;
}

/** A {@link ResourceSQL} over a ClickHouse client. */
export function clickhouseResourceSQL(client: ClickHouseClientLike): ResourceSQL {
  return {
    async query<T>(sql: string, parameters: Record<string, unknown>, signal: AbortSignal) {
      // CHECK GRANT returns rows but does not accept a SQL FORMAT clause.
      const result = await client.exec({
        query: sql,
        query_params: parameters,
        clickhouse_settings: { default_format: 'JSONEachRow' },
        abort_signal: signal,
      });
      const text = new TextDecoder().decode(await collectStreamBytes(result.stream));
      return text
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line): T => JSON.parse(line));
    },
    async command(sql, signal) {
      await client.command({ query: sql, abort_signal: signal });
    },
  };
}
