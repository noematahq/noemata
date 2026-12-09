import { ts } from '@noemata/tinyschema';

/**
 * The cluster name used by `clusterAllReplicas(_cluster_name, …)`, or `false`
 * for a server without a cluster.
 */
export type ClickHouseClusterConfig = string | false;

/** The cluster name when `db.clickhouse.cluster` is unset. */
export const DEFAULT_CLICKHOUSE_CLUSTER = 'default';

/**
 * The `_cluster_name` value when `db.clickhouse.cluster` is `false`. No
 * cluster has this name, so a call that reads it fails with ClickHouse's
 * `CLUSTER_DOESNT_EXIST` error, whose message quotes the value.
 */
export const NO_CLICKHOUSE_CLUSTER = 'no cluster: db.clickhouse.cluster is false';

export const clickHouseClusterConfigSchema = ts.exact<ClickHouseClusterConfig>()(
  ts.def(
    'ClickHouseClusterConfig',
    ts.raw<ClickHouseClusterConfig>({
      oneOf: [
        { type: 'string', minLength: 1 },
        { type: 'boolean', enum: [false] },
      ],
      description:
        'The cluster `clusterAllReplicas(_cluster_name, …)` reads, or `false` for a server without a cluster. Defaults to `default`.',
    }),
  ),
);

/** The `_cluster_name` value for `db.clickhouse.cluster`. */
export function resolveClickHouseClusterName(cluster: ClickHouseClusterConfig | undefined): string {
  if (cluster === false) {
    return NO_CLICKHOUSE_CLUSTER;
  }
  return cluster ?? DEFAULT_CLICKHOUSE_CLUSTER;
}
