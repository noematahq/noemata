import type { DeploymentSettings } from '@noemata/cwd/deployment/settings';
import { NO_CLICKHOUSE_CLUSTER } from '@noemata/specs/model/db/clickhouse_cluster.ts';

/**
 * Returns the `_cluster_name` value for a view. Uses the cluster recorded in
 * `settings`, or `NO_CLICKHOUSE_CLUSTER` when the settings record no cluster.
 * When `settings` is `null`, returns `configured`, resolved from the
 * connection's `db.clickhouse.cluster` by `resolveClickHouseClusterName`.
 */
export function clickHouseClusterName(
  settings: DeploymentSettings | null,
  configured: string,
): string {
  if (settings === null) {
    return configured;
  }
  return settings.db.clickhouse.cluster ?? NO_CLICKHOUSE_CLUSTER;
}
