import { describe, expect, it } from 'vitest';
import { NO_CLICKHOUSE_CLUSTER } from '@noemata/specs/model/db/clickhouse_cluster.ts';
import { clickHouseClusterName } from './clickhouse_cluster_name.ts';

describe('clickHouseClusterName', () => {
  it('reads the recorded cluster, and the configured one without settings', () => {
    expect({
      recorded: clickHouseClusterName(
        {
          db: { clickhouse: { cluster: 'replicas' } },
          collect: { schema: { owner: 'noemata' } },
          integrations: {},
        },
        'default',
      ),
      noCluster: clickHouseClusterName(
        {
          db: { clickhouse: { cluster: null } },
          collect: { schema: { owner: 'noemata' } },
          integrations: {},
        },
        'default',
      ),
      withoutSettings: clickHouseClusterName(null, 'configured'),
    }).toEqual({
      recorded: 'replicas',
      noCluster: NO_CLICKHOUSE_CLUSTER,
      withoutSettings: 'configured',
    });
  });
});
