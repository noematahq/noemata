import type { SingleTenantAppConfig } from '@noemata/app-config/config/app/single_tenant_config.ts';
import { resolveWorkflowSelection } from '@noemata/app-config/config/app/workflow_selection.ts';
import { CredentialRecords } from '@noemata/secrets/server/credential_records.ts';
import type { Coordinator } from '@noemata/std/coordination/coordinator.ts';
import { sharedDeploymentCoordinator } from '../storage/coordinator_of.ts';
import { createLocalAreaStorage } from '../storage/local_area_storage.ts';

/** Credential records available to a host for status reads. */
export interface CredentialRecordStores {
  local: CredentialRecords | null;
  shared: CredentialRecords | null;
}

/**
 * Opens records for the credential scopes that the server's workflow selection
 * can read. Status reads need no credential key and do not provision a key
 * file. Under `fs.local`, both scopes use local coordination files. Under
 * `fs.remote`, shared records use the coordinator returned by `coordinator`;
 * local records are omitted when the server runs only non-local workflows.
 */
export async function openCredentialRecords(options: {
  config: Pick<SingleTenantAppConfig, 'fs' | 'deployment' | 'workflows'>;
  projectDir: string;
  /** Returns the shared coordinator. Called only under `fs.remote`. */
  coordinator: () => Promise<Coordinator>;
}): Promise<CredentialRecordStores> {
  const { config, projectDir } = options;
  const deployment = config.deployment.name;
  const localCoordinator = () =>
    createLocalAreaStorage({ projectDir, deployment, areas: [] }).coordinator;
  if (!('remote' in config.fs)) {
    const coordinator = localCoordinator();
    return {
      local: new CredentialRecords(deployment, 'local', coordinator),
      shared: new CredentialRecords(deployment, 'shared', coordinator),
    };
  }
  const shared = sharedDeploymentCoordinator(config.fs, await options.coordinator());
  return {
    local:
      resolveWorkflowSelection(config) === 'non_local'
        ? null
        : new CredentialRecords(deployment, 'local', localCoordinator()),
    shared: shared === null ? null : new CredentialRecords(deployment, 'shared', shared),
  };
}
