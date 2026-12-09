import type { DatabaseSelection } from '@noemata/integration-sdk';
import {
  DEFAULT_CLICKHOUSE_PROMETHEUS_PORT,
  type ProjectClickHouseConfig,
} from '@noemata/project-config/db/db_clickhouse_config.ts';
import { resolveServicePort } from '@noemata/workspace/worktree.ts';
import { deriveClickHouseHosts } from '../project/db/derive_clickhouse_hosts.ts';

/**
 * Database endpoints integrations may use, with automatic scraping limited to
 * managed instances. `portOffset` is the worktree port offset of the project.
 */
export function integrationDatabaseSelection(
  db: ProjectClickHouseConfig,
  portOffset: number,
): DatabaseSelection {
  const binary = 'binary' in db.clickhouse ? db.clickhouse.binary : undefined;
  return {
    clickhouse: {
      hosts: deriveClickHouseHosts(db, portOffset),
      ...(binary
        ? {
            prometheusEndpoint: `http://127.0.0.1:${resolveServicePort(binary.prometheus_port, DEFAULT_CLICKHOUSE_PROMETHEUS_PORT, portOffset)}/metrics`,
          }
        : {}),
    },
  };
}
