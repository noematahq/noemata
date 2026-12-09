import { createClient, type ClickHouseClient } from '@clickhouse/client';
import type { GantryClickHouseConfig } from '../config/gantry_config.ts';

/**
 * Open a ClickHouse client for the bench's own statements — cache clears and
 * `system.query_log` correlation, not dashboard queries.
 *
 * The password (when `authentication: 'password'`) comes from the environment
 * (`NOEMATA_CH_PASSWORD`), never the config file. Callers must `close()` it.
 */
export function createBenchClickHouseClient(clickhouse: GantryClickHouseConfig): ClickHouseClient {
  const { external } = clickhouse;
  const withPassword = external.authentication === 'password';
  return createClient({
    url: external.hosts,
    database: external.database,
    username: withPassword ? (process.env.NOEMATA_CH_USER ?? 'default') : 'default',
    ...(withPassword ? { password: process.env.NOEMATA_CH_PASSWORD } : {}),
    application: 'gantry',
  });
}

/** Run a statement that returns no rows (`SYSTEM DROP … CACHE`, `SYSTEM FLUSH LOGS`). */
export async function clickHouseCommand(ch: ClickHouseClient, query: string): Promise<void> {
  await ch.command({ query });
}

/** Run a query and return its rows. */
export async function clickHouseQueryRows<T>(ch: ClickHouseClient, query: string): Promise<T[]> {
  const result = await ch.query({ query, format: 'JSONEachRow' });
  return result.json<T>();
}
