import { credentialStoreAccess } from '@noemata/deployment/secrets/open_credential_stores.ts';
import { CredentialWriteUnavailableError } from '@noemata/secrets/server/credential_store_errors.ts';
import { credentialScopeOf } from '@noemata/secrets/shared/credential_client.ts';
import type { CredentialStore } from '@noemata/secrets/server/credential_store.ts';
import type { ProjectDB } from '../project/db/project_db.ts';

/** Calls `fn` with the project's credential store for the scope of `path`. */
export function withSecretStore<T>(
  db: ProjectDB,
  path: string,
  signal: AbortSignal,
  fn: (store: CredentialStore) => Promise<T>,
): Promise<T> {
  return withCredentialStore(db, credentialScopeOf(path), signal, fn);
}

/**
 * Calls `fn` with the project's credential store for `scope`, using the
 * server's deployment, key configuration, and path-scope rules. Local
 * credentials are always writable from the CLI. Under `fs.remote`, a shared
 * credential needs the deployment credential key and reads through the
 * deployment that {@link ProjectDB.withDeploymentCoordinator} keeps open for
 * the command.
 */
export async function withCredentialStore<T>(
  db: ProjectDB,
  scope: 'local' | 'shared',
  signal: AbortSignal,
  fn: (store: CredentialStore) => Promise<T>,
): Promise<T> {
  const store = (await projectCredentialStores(db))[scope];
  if (store === null) {
    throw new CredentialWriteUnavailableError({ managed: scope });
  }
  return store(fn, signal);
}

/** The project's credential stores by scope, as {@link withCredentialStore} opens them. */
export async function projectCredentialStores(
  db: ProjectDB,
): Promise<ReturnType<typeof credentialStoreAccess>> {
  return credentialStoreAccess({
    config: await db.serverConfig(),
    projectDir: db.project.dir,
    withCoordinator: (use, signal) => db.withDeploymentCoordinator(use, signal),
    local: 'always',
  });
}
