import type { DeploymentHistory } from '@noemata/cwd/deployment/history';
import type {
  PublicationInstallMode,
  PublicationInstallation,
} from '@noemata/cwd/deployment/publication';
import { DeploymentNotInitializedError } from '@noemata/cwd/deployment/errors';
import { DeploymentLayer } from '@noemata/cwd/file_layer/deployment';
import type { LayeredWorkingDirectory } from '@noemata/cwd/layered';
import type { FrameStore } from '@noemata/frames/shared/store/frame_store.ts';
import {
  frameStoreOver,
  openLayeredFrameStore,
} from '@noemata/frames/shared/store/open_layered_frame_store.ts';
import { resourceChecksOf } from '@noemata/frames/shared/db/resources/check_resources.ts';
import type { CredentialClient } from '@noemata/secrets/shared/credential_client.ts';
import { clickhouseSQLDriver } from '../clickhouse_sql_driver.ts';
import type { ResourceInstallLock } from './resource_install_lock.ts';
import type {
  AdoptionApproval,
  ClickHouseResourceInstaller,
  DeploymentResourcePlan,
  RetiringObject,
} from './resource_installer.ts';

export interface PublicationResourcesOptions {
  installer: ClickHouseResourceInstaller;
  /** Lock held during a deployment's resource installation. */
  lock: ResourceInstallLock;
  /** Called with the plan and the objects to retire, before anything runs. */
  onPlan(plan: DeploymentResourcePlan, retiring: readonly RetiringObject[]): void;
  /** Checks the credentials that the revision's secret declarations select. */
  credentials: CredentialClient | null;
  /** The tables without an owner comment that installation may adopt. */
  adoption: AdoptionApproval;
}

/**
 * The plan of the resources revision `id` declares, against the database's
 * state: what `noemata resource` plans, reinstalls and prunes against.
 */
export async function planStoredRevisionResources(
  installer: ClickHouseResourceInstaller,
  history: DeploymentHistory,
  id: string,
  credentials: CredentialClient | null,
  signal: AbortSignal,
): Promise<DeploymentResourcePlan> {
  const store = await storedRevisionStore(installer, history, id, credentials, signal);
  return installer.plan(await store.resourceDeclarations(), signal);
}

/** A frame store over the files of stored revision `id`. */
async function storedRevisionStore(
  installer: ClickHouseResourceInstaller,
  history: DeploymentHistory,
  id: string,
  credentials: CredentialClient | null,
  signal: AbortSignal,
): Promise<FrameStore> {
  await history.revision(id, signal);
  return openLayeredFrameStore(
    [new DeploymentLayer({ history, revision: { pinned: { id } } })],
    {
      dialect: clickhouseSQLDriver.viewDialect,
      resources: resourceChecksOf(clickhouseSQLDriver, installer.deployment),
      credentials,
      planner: null,
    },
    null,
    signal,
  );
}

/** Installs a stored revision's resources before its head is activated. */
export function storedRevisionInstallation(
  options: PublicationResourcesOptions,
  history: DeploymentHistory,
  id: string,
  signal: AbortSignal,
): Promise<PublicationInstallation> {
  return prepareInstallation(
    options,
    (held) => storedRevisionStore(options.installer, history, id, options.credentials, held),
    signal,
    'install',
  );
}

/** Resumes or repairs the served revision's resources without publishing files. */
export async function reinstallResources(
  options: PublicationResourcesOptions,
  history: DeploymentHistory,
  signal: AbortSignal,
  mode: PublicationInstallMode,
): Promise<void> {
  const installation = await prepareInstallation(
    options,
    async (held) => {
      const id = await history.headID(held);
      if (id === null) {
        throw new DeploymentNotInitializedError();
      }
      return storedRevisionStore(options.installer, history, id, options.credentials, held);
    },
    signal,
    mode,
  );
  try {
    await installation.activate(signal);
    await installation.settle(signal);
  } finally {
    await installation.release();
  }
}

/** Installs the revision's database resources as part of publication. */
export function publicationResources(
  options: PublicationResourcesOptions,
): (
  directory: LayeredWorkingDirectory,
  signal: AbortSignal,
  mode: PublicationInstallMode,
) => Promise<PublicationInstallation> {
  return (directory, signal, mode) =>
    prepareInstallation(
      options,
      async () =>
        frameStoreOver(directory, {
          dialect: clickhouseSQLDriver.viewDialect,
          resources: resourceChecksOf(clickhouseSQLDriver, options.installer.deployment),
          credentials: options.credentials,
          planner: null,
        }),
      signal,
      mode,
    );
}

async function prepareInstallation(
  options: PublicationResourcesOptions,
  storeOf: (signal: AbortSignal) => Promise<FrameStore>,
  signal: AbortSignal,
  mode: PublicationInstallMode,
): Promise<PublicationInstallation> {
  const { installer } = options;
  if (mode === 'plan') {
    const store = await storeOf(signal);
    const plan = await installer.plan(await store.resourceDeclarations(), signal);
    options.onPlan(plan, await installer.retiring(plan, signal));
    installer.assertInstallable(plan, options.adoption);
    // Check grants during planning so dry runs report missing resource grants.
    await installer.assertGrants(plan, signal);
    return { activate: async () => {}, settle: async () => {}, release: async () => {} };
  }
  const tenure = await options.lock.acquire(signal);
  // Every step stops when the lock is lost, as well as with its caller.
  const held = (caller: AbortSignal) => AbortSignal.any([caller, tenure.signal]);
  try {
    const store = await storeOf(held(signal));
    const plan = await installer.plan(await store.resourceDeclarations(), held(signal));
    const retiring = await installer.retiring(plan, held(signal));
    options.onPlan(plan, retiring);
    installer.assertInstallable(plan, options.adoption);
    await installer.assertGrants(plan, held(signal));
    await installer.install(plan, held(signal));
    return {
      activate: (signal) => installer.activate(plan, held(signal)),
      settle: async (signal) => {
        await Promise.all([
          installer.retire(plan, retiring, held(signal)),
          installer.release(plan, held(signal)),
        ]);
        await installer.converge(plan, held(signal));
      },
      release: () => tenure.release(),
    };
  } catch (error) {
    await tenure.release();
    throw error;
  }
}
