import { defaultDatabaseOf } from '@noemata/client/default_database.ts';
import { ClickHouseChannel } from '@noemata/clickhouse/client/channel.ts';
import type { BasicAuth } from '@noemata/specs/model/auth/auth.ts';
import { DEFAULT_CLICKHOUSE_CLUSTER } from '@noemata/specs/model/db/clickhouse_cluster.ts';
import { collectErrorMessages } from '@noemata/std/error.ts';
import type { ProjectClickHouseConfig } from '@noemata/project-config/db/db_clickhouse_config.ts';
import { compareVersions } from '../../services/clickhouse/version_compare.ts';
import { deriveClickHouseCluster, deriveClickHouseConnection } from './derive_clickhouse_db.ts';

/**
 * The outcome of {@link detectClickHouseCompatibility}: the oldest server
 * release in `major.minor` format, or the reason no version was read.
 */
export type ClickHouseCompatibilityDetection =
  { detected: { version: string } } | { unreachable: { reason: string } };

/**
 * Reads the version of every replica in the project's ClickHouse cluster, or
 * of the connected server when `db.clickhouse.cluster` is `false`, and returns
 * the oldest one as `major.minor`.
 */
export async function detectClickHouseCompatibility(
  db: ProjectClickHouseConfig,
  portOffset: number,
  auth: BasicAuth,
  signal: AbortSignal,
): Promise<ClickHouseCompatibilityDetection> {
  signal.throwIfAborted();
  const clickhouse = deriveClickHouseConnection(db, portOffset);
  const cluster = deriveClickHouseCluster(db);
  const channel = await ClickHouseChannel.open({ ...clickhouse, coordination: 'none' }, signal);
  try {
    const versions = await channel
      .as({ auth, database: defaultDatabaseOf({ clickhouse }) })
      .serverVersions(cluster === false ? null : (cluster ?? DEFAULT_CLICKHOUSE_CLUSTER), signal);
    const oldest = oldestMinorVersion(versions);
    return oldest === null
      ? { unreachable: { reason: 'ClickHouse returned no version' } }
      : { detected: { version: oldest } };
  } catch (error) {
    signal.throwIfAborted();
    // ClickHouse appends advice on further lines of an error message.
    const reason = collectErrorMessages(error)
      .map((message) => message.split('\n')[0]!.trim())
      .join('; ');
    return { unreachable: { reason: reason || 'Unknown error' } };
  } finally {
    await channel.close();
  }
}

/** Returns the oldest of `versions` as `major.minor`, or `null` for an empty list. */
export function oldestMinorVersion(versions: readonly string[]): string | null {
  const oldest = [...versions].sort(compareVersions)[0];
  if (oldest === undefined) {
    return null;
  }
  return oldest.split('.').slice(0, 2).join('.');
}
