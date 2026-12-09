import type { DeploymentDBSettings } from '@noemata/cwd/deployment/settings';
import {
  DEFAULT_CLICKHOUSE_CLUSTER,
  type ClickHouseClusterConfig,
} from '@noemata/specs/model/db/clickhouse_cluster.ts';

/**
 * Projects the resolved `db.clickhouse.cluster` into the database settings of
 * a revision: the cluster name, `default` when unset, or `null` when it is
 * `false`.
 */
export function projectDBSettings(
  cluster: ClickHouseClusterConfig | undefined,
): DeploymentDBSettings {
  return {
    clickhouse: {
      cluster: cluster === false ? null : (cluster ?? DEFAULT_CLICKHOUSE_CLUSTER),
    },
  };
}
