import { defaultDatabaseOf } from '@noemata/client/default_database.ts';
import type { DBChannels } from '@noemata/client/types.ts';
import type { SingleTenantAppConfig } from '@noemata/app-config/config/app/single_tenant_config.ts';
import { getInstanceIdentityAuth } from '@noemata/deployment/auth/instance_identity.ts';
import { sessionTable } from './session_table.ts';

/** Whether the server stores sessions in the database (`api.session.storage: db`). */
export function storesSessionsInDatabase(config: Pick<SingleTenantAppConfig, 'api'>): boolean {
  return 'db' in config.api.session.storage;
}

/**
 * Refuses to start while the sessions table the server stores sessions in is
 * missing: the storage client never creates it, and `noemata config` does. The
 * read runs as the database instance identity and throws `DBStorageTableError`
 * with the code `not_initialized`, whose message names the command.
 */
export async function checkSessionStorageAtStartup(options: {
  config: SingleTenantAppConfig;
  channels: DBChannels;
}): Promise<void> {
  const { config, channels } = options;
  if (!storesSessionsInDatabase(config)) {
    return;
  }
  const channel = await channels.for(config.db);
  await channel
    .as({ auth: getInstanceIdentityAuth(config.db), database: defaultDatabaseOf(config.db) })
    .storage(config.deployment.name)
    .unique(sessionTable)
    .has({ sid: 'startup-check' });
}
