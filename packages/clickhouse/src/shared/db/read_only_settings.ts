import type { ClickHouseReadOnlyLevel } from '@noemata/specs/model/db/clickhouse_query_settings.ts';

/**
 * Returns settings that apply `level` and cancel the server query when its
 * HTTP client disconnects.
 */
export function readOnlyQuerySettings(level: ClickHouseReadOnlyLevel) {
  return { readonly: level, cancel_http_readonly_queries_on_client_close: 1 } as const;
}
