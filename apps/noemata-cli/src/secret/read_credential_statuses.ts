import { isLocalPath } from '@noemata/cwd/file_store/local_path';
import { createLocalAreaStorage } from '@noemata/deployment/storage/local_area_storage.ts';
import { CredentialRecords } from '@noemata/secrets/server/credential_records.ts';
import {
  createCredentialClient,
  credentialCapabilities,
} from '@noemata/secrets/server/create_credential_client.ts';
import type { CredentialAvailability } from '@noemata/frames-schema/secrets/credential_availability.ts';
import {
  lazyCredentialClient,
  type CredentialClient,
  type CredentialDeclaration,
} from '@noemata/secrets/shared/credential_client.ts';
import type { Coordinator } from '@noemata/std/coordination/coordinator.ts';
import type { ProjectDB } from '../project/db/project_db.ts';
import { projectCredentialStores } from './with_secret_store.ts';

/**
 * Checks each declaration against the project's credential records and the
 * command's secret environment. Returns statuses in declaration order. Status
 * checks need no credential key. Local declarations use local coordination
 * files. Shared declarations use those files under `fs.local` and, under
 * `fs.remote`, the deployment that {@link ProjectDB.withDeploymentCoordinator}
 * keeps open for the command. Environment sources are
 * `unavailable` unless the server config allows environment secrets.
 */
export async function readCredentialStatuses(
  db: ProjectDB,
  declarations: readonly CredentialDeclaration[],
  signal: AbortSignal,
): Promise<CredentialAvailability[]> {
  const [config, environment] = await Promise.all([db.serverConfig(), db.secretEnvironment()]);
  const deployment = config.deployment.name;
  const managed = declarations.filter(({ source }) => 'managed' in source);
  const hasLocal = managed.some(({ path }) => isLocalPath(path));
  const hasShared = managed.some(({ path }) => !isLocalPath(path));
  const fsLocal = 'local' in config.fs;
  const localCoordinator =
    fsLocal || hasLocal
      ? createLocalAreaStorage({ projectDir: db.project.dir, deployment, areas: [] }).coordinator
      : null;
  const read = (shared: Coordinator | null) =>
    createCredentialClient({
      records: {
        local:
          hasLocal && localCoordinator !== null
            ? new CredentialRecords(deployment, 'local', localCoordinator)
            : null,
        shared: shared === null ? null : new CredentialRecords(deployment, 'shared', shared),
      },
      // Status checks write nothing.
      stores: { local: null, shared: null },
      environment,
    }).statuses(declarations, signal);
  if (fsLocal || !hasShared) {
    return read(fsLocal ? localCoordinator : null);
  }
  return db.withDeploymentCoordinator(read, signal);
}

/**
 * A client for the project's credentials: checks go through
 * {@link readCredentialStatuses}, and writes go to the stores that
 * {@link projectCredentialStores} opens. Shared credentials under `fs.remote`
 * are writable only with the credential key.
 */
export function projectCredentialClient(db: ProjectDB): CredentialClient {
  return lazyCredentialClient(async () => {
    const [stores, environment] = await Promise.all([
      projectCredentialStores(db),
      db.secretEnvironment(),
    ]);
    const writer = createCredentialClient({
      records: { local: null, shared: null },
      stores,
      environment,
    });
    // The CLI checks both scopes, so a scope without a store still reports `status`.
    const capabilities = credentialCapabilities({
      records: { local: true, shared: true },
      stores: { local: stores.local !== null, shared: stores.shared !== null },
      environment,
    });
    return {
      statuses: (declarations, signal) => readCredentialStatuses(db, declarations, signal),
      capabilities: async (signal) => {
        signal.throwIfAborted();
        return capabilities;
      },
      set: writer.set,
      delete: writer.delete,
    };
  });
}
