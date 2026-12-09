import { defaultDatabaseOf } from '@noemata/client/default_database.ts';
import type { DBChannels } from '@noemata/client/types.ts';
import { resolveFileStoreAreas } from '@noemata/cwd/file_store/areas';
import type { SingleTenantAppConfig } from '@noemata/app-config/config/app/single_tenant_config.ts';
import { getInstanceIdentityAuth } from '../auth/instance_identity.ts';
import { coordinatorOf } from './coordinator_of.ts';
import { openServableDeployment, type ServableDeployment } from './open_deployment.ts';

/**
 * Opens the deployment for the reads the server makes outside a request. The
 * coordinator and the file store run as the database instance identity. A
 * disk deployment is opened without a file store.
 */
export async function openStandingDeployment(options: {
  config: SingleTenantAppConfig;
  /** The project directory the server runs for. */
  projectDir: string;
  channels: DBChannels;
  signal: AbortSignal;
}): Promise<ServableDeployment> {
  const { config, projectDir, channels, signal } = options;
  const channel = await channels.for(config.db);
  const connection = channel.as({
    auth: getInstanceIdentityAuth(config.db),
    database: defaultDatabaseOf(config.db),
  });
  return openServableDeployment(config.fs, {
    deployment: config.deployment.name,
    projectDir,
    areas: resolveFileStoreAreas(config.workflows),
    coordinator: await coordinatorOf(connection),
    openFileStore: async (store) => {
      const { ClickHouseConnection } = await import('@noemata/clickhouse/client/connection.ts');
      if (!(connection instanceof ClickHouseConnection)) {
        throw new Error('Expected a ClickHouse connection to read the deployment.');
      }
      return connection.storage(config.deployment.name).fileStore(store);
    },
    signal,
  });
}
