import { storesSessionsInDatabase } from '@noemata/noemata-api/api/session/session_storage_check.ts';
import { resolveTenantConfig } from '@noemata/deployment/config/resolve_tenant_config.ts';
import { sessionTable } from '@noemata/noemata-api/api/session/session_table.ts';
import type { ProjectDB } from '../db/project_db.ts';

/**
 * Creates the sessions table where the server stores sessions in ClickHouse,
 * in the database and namespace of the project's data target. The server
 * never creates it and refuses to start without it.
 */
export async function ensureSessionTable(options: {
  db: ProjectDB;
  signal: AbortSignal;
}): Promise<void> {
  const { db, signal } = options;
  // The server checks the default tenant's sessions at startup, so the CLI creates that tenant's table.
  const server = await resolveTenantConfig(await db.serverConfig(), 'default');
  if (!storesSessionsInDatabase(server)) {
    return;
  }
  const { connection, deployment } = await db.connect({
    requestTimeout: null,
    coordination: async () => 'none',
  });
  await connection.storage(deployment).unique(sessionTable).ensureSchema(signal);
}
