import type { Project } from '@noemata/project-config/project_config.ts';
import {
  lazyCredentialClient,
  type CredentialClient,
} from '@noemata/secrets/shared/credential_client.ts';
import type { Logger } from '@noemata/telemetry/logger';

/**
 * Returns a client for `project`'s credentials, as `projectCredentialClient`
 * opens it. The client connects to the project's database on its first call,
 * and `resources` closes the connection when the command ends.
 */
export function createProjectCredentialClient(
  project: Project,
  logger: Logger,
  resources: AsyncDisposableStack,
): CredentialClient {
  // The database and credential modules load on the first call, so commands
  // that check no credentials do not load them.
  return lazyCredentialClient(async () => {
    const [{ openProjectDB }, { projectCredentialClient }] = await Promise.all([
      import('../project/db/project_db.ts'),
      import('../secret/read_credential_statuses.ts'),
    ]);
    const db = await openProjectDB({ project, logger });
    resources.defer(() => db.close());
    return projectCredentialClient(db);
  });
}
