import type { SingleTenantAppConfig } from '@noemata/app-config/config/app/single_tenant_config.ts';
import { resolveWorkflowSelection } from '@noemata/app-config/config/app/workflow_selection.ts';
import type { AtomicCredentialStore } from '@noemata/secrets/server/atomic_credential_store.ts';
import type { CredentialStoreAccess } from '@noemata/secrets/server/create_credential_client.ts';
import type { Coordinator } from '@noemata/std/coordination/coordinator.ts';
import { sharedDeploymentCoordinator } from '../storage/coordinator_of.ts';
import { createLocalCredentialStores } from './create_local_credential_stores.ts';
import { createSharedCredentialStore } from './create_shared_credential_store.ts';

/** The credential stores of a server, or `null` for a store it does not serve. */
export interface CredentialStores {
  local: AtomicCredentialStore | null;
  shared: AtomicCredentialStore | null;
}

/** The scopes whose credentials a server's workflows read, and so the scopes it can write. */
function servedCredentialScopes(
  config: Pick<SingleTenantAppConfig, 'fs' | 'encryption' | 'workflows'>,
): { local: boolean; shared: boolean } {
  if (!('remote' in config.fs)) {
    return { local: true, shared: true };
  }
  return {
    local: resolveWorkflowSelection(config) !== 'non_local',
    shared: config.encryption.credential_key !== null,
  };
}

/**
 * Returns access to the credential stores that write values, by scope, or
 * `null` for a scope the host cannot write. Under `fs.local`, both scopes are
 * in the local store files. Under `fs.remote`, shared credentials need the
 * credential key and read through `withCoordinator`; local credentials follow
 * the server's workflow selection with `local: 'served'`, and are always
 * writable with `local: 'always'`, as on a developer's machine. Each access
 * opens only the store of its scope.
 */
export function credentialStoreAccess(options: {
  config: Pick<SingleTenantAppConfig, 'fs' | 'deployment' | 'encryption' | 'workflows'>;
  projectDir: string;
  /** Calls `use` with the shared coordinator. Called only for shared credentials under `fs.remote`. */
  withCoordinator: <T>(
    use: (coordinator: Coordinator) => Promise<T>,
    signal: AbortSignal,
  ) => Promise<T>;
  local: 'served' | 'always';
}): { local: CredentialStoreAccess | null; shared: CredentialStoreAccess | null } {
  const { config, projectDir } = options;
  const deployment = config.deployment.name;
  const scopes = servedCredentialScopes(config);
  const localStore =
    (scope: 'local' | 'shared'): CredentialStoreAccess =>
    async (use, signal) =>
      use((await createLocalCredentialStores({ projectDir, deployment }, signal))[scope]);
  if (!('remote' in config.fs)) {
    return { local: localStore('local'), shared: localStore('shared') };
  }
  const { fs } = config;
  const key = config.encryption.credential_key;
  return {
    local: options.local === 'always' || scopes.local ? localStore('local') : null,
    shared:
      key === null
        ? null
        : (use, signal) =>
            options.withCoordinator(
              (coordinator) =>
                use(
                  createSharedCredentialStore(
                    deployment,
                    key,
                    sharedDeploymentCoordinator(fs, coordinator),
                  )!,
                ),
              signal,
            ),
  };
}

/**
 * Opens the credential stores that a server's workflows read. The local
 * stores exist unless an `fs.remote` server runs only non-local workflows.
 * Under `fs.local`, shared credentials are in the local store files. Under
 * `fs.remote`, the shared store reads through the coordinator that
 * `coordinator` returns, and is `null` without the credential key.
 */
export async function openCredentialStores(options: {
  config: Pick<SingleTenantAppConfig, 'fs' | 'deployment' | 'encryption' | 'workflows'>;
  projectDir: string;
  /** Returns the shared coordinator. Called only under `fs.remote`. */
  coordinator: () => Promise<Coordinator>;
  signal: AbortSignal;
}): Promise<CredentialStores> {
  const { config, projectDir, signal } = options;
  const deployment = config.deployment.name;
  if (!('remote' in config.fs)) {
    const { local, shared } = await createLocalCredentialStores({ projectDir, deployment }, signal);
    return { local, shared };
  }
  const [local, coordinator] = await Promise.all([
    servedCredentialScopes(config).local
      ? createLocalCredentialStores({ projectDir, deployment }, signal)
      : null,
    options.coordinator(),
  ]);
  const shared = createSharedCredentialStore(
    deployment,
    config.encryption.credential_key,
    sharedDeploymentCoordinator(config.fs, coordinator),
  );
  return { local: local?.local ?? null, shared };
}
