import type { ClickHouseClient } from '@clickhouse/client';
import { clickHouseCommand, clickHouseQueryRows } from './ch_http.ts';
import type { ClickHouseCategoryCost, ClickHouseCost } from './types.ts';

interface QueryLogAggregate {
  category: 'dashboard' | 'other';
  c: string | number;
  exec_ms: string | number;
  rows: string | number;
}

/** The wall-clock window of a run, used to scope the `system.query_log` scan. */
export interface RunWindow {
  fromMs: number;
  toMs: number;
}

function emptyCategory(): ClickHouseCategoryCost {
  return { queryCount: 0, execMsSum: 0, readRowsSum: 0 };
}

/**
 * ClickHouse server cost for a run window (from `system.query_log`, QueryFinish),
 * split by what each query touched: `dashboard` (reads an OTel data table, `otel_*`)
 * vs `other` (the product's file store / working dir, schema & catalog introspection,
 * system tables). The split comes from `query_log.tables`, so it's product-agnostic
 * — a Noemata working-dir query and a Grafana datasource schema probe both land in
 * `other`. gantry's own correlation queries against `system.query_log` are excluded.
 *
 * Two limitations (acceptable only because the bench runs one measurement at a time
 * and clears the query cache first):
 * - The window is the bench host's wall clock matched against the CH server's
 *   `event_time`; large host↔server skew shifts it (the caller's ±1–2s pad covers
 *   normal NTP drift).
 * - On a SHARED ClickHouse other tenants' queries fall in the window too. For an
 *   accurate per-category cost, point the bench at a dedicated ClickHouse.
 */
export async function clickHouseCostForWindow(
  ch: ClickHouseClient,
  window: RunWindow,
): Promise<ClickHouseCost> {
  await clickHouseCommand(ch, 'SYSTEM FLUSH LOGS').catch(() => undefined);

  const rows = await clickHouseQueryRows<QueryLogAggregate>(
    ch,
    `SELECT
       if(arrayExists(t -> position(t, 'otel_') > 0, tables), 'dashboard', 'other') AS category,
       count() AS c,
       sum(query_duration_ms) AS exec_ms,
       sum(read_rows) AS rows
     FROM system.query_log
     WHERE type = 'QueryFinish'
       AND is_initial_query
       AND positionCaseInsensitive(query, 'system.query_log') = 0
       AND event_time_microseconds >= fromUnixTimestamp64Milli(${window.fromMs})
       AND event_time_microseconds <= fromUnixTimestamp64Milli(${window.toMs})
     GROUP BY category`,
  );

  const cost: ClickHouseCost = { dashboard: emptyCategory(), other: emptyCategory() };
  for (const row of rows) {
    const bucket = row.category === 'dashboard' ? cost.dashboard : cost.other;
    bucket.queryCount = Number(row.c);
    bucket.execMsSum = Number(row.exec_ms);
    bucket.readRowsSum = Number(row.rows);
  }
  return cost;
}
