import type { ClickHouseClientLike } from '../db/clickhouse_client_like.ts';

/**
 * Whether the backend accepts `KeeperMap` tables. `false` only for the one
 * legitimate reason to skip a Keeper-backed suite — no `keeper_map_path_prefix`
 * configured (the chDB engine the default harness runs on has no Keeper).
 * Any other failure (connection refused, auth, a `DROP` failing after the
 * `CREATE` succeeded) propagates, so a broken deployment fails the suite
 * instead of silently skipping it.
 */
export async function probeKeeperMap(
  client: ClickHouseClientLike,
  prefix: string,
): Promise<boolean> {
  const table = `default.${prefix}_probe`;
  try {
    await client.command({
      query: `CREATE TABLE ${table} (key String, value String) ENGINE = KeeperMap('/${prefix}_probe') PRIMARY KEY key`,
    });
  } catch (error) {
    if (error instanceof Error && error.message.includes('keeper_map_path_prefix')) {
      return false;
    }
    throw error;
  }
  await client.command({ query: `DROP TABLE ${table} SYNC` });
  return true;
}
