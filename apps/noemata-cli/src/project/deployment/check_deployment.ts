import { DBStorageTableError } from '@noemata/client/storage/errors.ts';
import type { DeploymentRevision } from '@noemata/cwd/deployment/revision';
import { resolveTenantConfig } from '@noemata/deployment/config/resolve_tenant_config.ts';
import {
  readDeploymentReadiness,
  type DeploymentInitializationStep,
} from '@noemata/deployment/storage/assert_deployment_servable.ts';
import { fileStoreSchemaStatus } from '@noemata/deployment/storage/open_deployment.ts';
import { storesSessionsInDatabase } from '@noemata/noemata-api/api/session/session_storage_check.ts';
import { sessionTable } from '@noemata/noemata-api/api/session/session_table.ts';
import type { Logger } from '@noemata/telemetry/logger';
import type { Project } from '@noemata/project-config/project_config.ts';
import type { ProjectDB } from '../db/project_db.ts';
import { withProjectDB } from '../db/project_db.ts';
import { withProjectDeployment } from './with_project_deployment.ts';

/**
 * An initialization step for a project's deployment: a step of the server's
 * startup check, or `sessions_table`, which creates the table the server
 * stores sessions in.
 */
export type ProjectInitializationStep = DeploymentInitializationStep | { sessions_table: {} };

/**
 * The deployment is ready with its served revision, or pending with required
 * initialization steps.
 */
export type DeploymentCheck =
  { ready: { revision: DeploymentRevision } } | { pending: { steps: ProjectInitializationStep[] } };

/**
 * Checks the deployment state required at server startup. Reads the sessions
 * table without writing, and the coordination table, file-store schema
 * marker, and head through `readDeploymentReadiness`. Throws when the schema
 * or deployment format needs operator action.
 */
export async function checkDeployment(options: {
  project: Project;
  logger: Logger;
  signal: AbortSignal;
}): Promise<DeploymentCheck> {
  const { project, logger, signal } = options;
  return withProjectDB({ project, logger }, async (db) => {
    const sessions = await sessionsStep(db);
    return withProjectDeployment(
      { db, reads: 'serving', signal },
      async ({ history, fileStore }) => {
        const readiness = await readDeploymentReadiness(
          { history, schemaStatus: fileStoreSchemaStatus(fileStore) },
          signal,
        );
        if ('ready' in readiness && sessions === null) {
          return { ready: { revision: await history.revision(readiness.ready.head, signal) } };
        }
        return {
          pending: {
            steps: [
              ...(sessions === null ? [] : [sessions]),
              ...('pending' in readiness ? readiness.pending.steps : []),
            ],
          },
        };
      },
    );
  });
}

/** Returns an initialization step when ClickHouse session storage lacks its table. */
async function sessionsStep(db: ProjectDB): Promise<ProjectInitializationStep | null> {
  const server = await resolveTenantConfig(await db.serverConfig(), 'default');
  if (!storesSessionsInDatabase(server)) {
    return null;
  }
  const { connection, deployment } = await db.connect({
    requestTimeout: null,
    coordination: async () => 'none',
  });
  try {
    await connection.storage(deployment).unique(sessionTable).has({ sid: 'startup-check' });
    return null;
  } catch (error) {
    if (error instanceof DBStorageTableError && error.code === 'not_initialized') {
      return { sessions_table: {} };
    }
    throw error;
  }
}
