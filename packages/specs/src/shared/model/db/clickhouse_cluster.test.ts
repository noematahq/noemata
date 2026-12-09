import { expect, it } from 'vitest';
import {
  NO_CLICKHOUSE_CLUSTER,
  resolveClickHouseClusterName,
  type ClickHouseClusterConfig,
} from './clickhouse_cluster.ts';

it('resolves an unset cluster to `default`, keeps a name, and binds a missing name for `false`', () => {
  const configs: (ClickHouseClusterConfig | undefined)[] = [undefined, 'replicas', false];
  expect(configs.map((cluster) => resolveClickHouseClusterName(cluster))).toEqual([
    'default',
    'replicas',
    NO_CLICKHOUSE_CLUSTER,
  ]);
});
