import type { FSConfig } from '@noemata/app-config/config/app/fs_config.ts';
import type { DBConnection } from '@noemata/client/types.ts';
import type { Coordinator } from '@noemata/std/coordination/coordinator.ts';
import { NoCoordinatorError } from './storage_errors.ts';

/**
 * Returns the connection's coordinator, which holds the deployment head and
 * other atomic areas. KeeperMap statements use the connection's credentials.
 * Connections without a coordinator cannot read a deployment.
 */
export async function coordinatorOf(connection: DBConnection): Promise<Coordinator> {
  const { ClickHouseConnection } = await import('@noemata/clickhouse/client/connection.ts');
  if (!(connection instanceof ClickHouseConnection) || connection.coordination === null) {
    throw new NoCoordinatorError();
  }
  return connection.coordination;
}

/**
 * The shared coordinator of a validated deployment, or null for a machine-local deployment.
 * createDBChannels enforces shared coordination for fs.remote before supplying this coordinator.
 */
export function sharedDeploymentCoordinator(
  fs: FSConfig,
  coordinator: Coordinator,
): Coordinator | null {
  return 'remote' in fs ? coordinator : null;
}
