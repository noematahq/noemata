import { hostname } from 'node:os';
import {
  ClickHouseResourceInstaller,
  type AdoptionApproval,
} from '@noemata/clickhouse/shared/db/resources/resource_installer.ts';
import { fileResourceLedger } from '@noemata/clickhouse/shared/db/resources/resource_ledger_store.ts';
import type { FileLayer } from '@noemata/cwd/file_layer';
import {
  serverClock,
  type ResourceProgress,
} from '@noemata/clickhouse/shared/db/resources/run_resource_steps.ts';
import {
  publicationResources,
  type PublicationResourcesOptions,
} from '@noemata/clickhouse/shared/db/resources/publication_resources.ts';
import { coordinatorInstallLock } from '@noemata/clickhouse/shared/db/resources/resource_install_lock.ts';
import type { PublishDraftOptions } from '@noemata/cwd/deployment/publication';
import type { CredentialClient } from '@noemata/secrets/shared/credential_client.ts';
import type { ResourceStateUpgrade } from '../upgrade/resource_state.ts';
import type { ProjectDB } from '../project/db/project_db.ts';
import type { ProjectDeployment } from '../project/deployment/with_project_deployment.ts';

/**
 * The request timeout of resource statements, in seconds. A backfill chunk
 * aggregates a day of source rows in one insert, which takes longer than a
 * frame query may.
 */
const RESOURCE_REQUEST_TIMEOUT_S = 3600;

/** Who holds an installation lock this process takes: the user, the host and the process. */
export function installationHolder(username: string): string {
  return `${username} on ${hostname()} (pid ${process.pid})`;
}

export interface WithProjectResourcesOptions {
  /** The project's ClickHouse, which opens the installer's connection. */
  db: ProjectDB;
  /** Deployment area layers used to read and write the resource ledger. */
  areaLayers: readonly FileLayer[];
  onProgress(progress: ResourceProgress): void;
  /** Cancels outstanding resource ledger reads. */
  signal: AbortSignal;
}

/**
 * Opens a connection with the resource-statement timeout and passes an
 * installer for the deployment to `fn`. `db` closes the connection.
 */
export async function withProjectResources<T>(
  options: WithProjectResourcesOptions,
  fn: (installer: ClickHouseResourceInstaller) => Promise<T>,
): Promise<T> {
  const { db } = options;
  const { connection, database, deployment } = await db.connect({
    requestTimeout: RESOURCE_REQUEST_TIMEOUT_S,
    coordination: async () => 'none',
  });
  return fn(
    new ClickHouseResourceInstaller({
      sql: connection.resources,
      ledger: fileResourceLedger({
        layers: options.areaLayers,
        database,
        signal: options.signal,
      }),
      deployment,
      database,
      logger: db.logger,
      clock: serverClock(connection.resources),
      onProgress: options.onProgress,
    }),
  );
}

export interface WithPublicationResourcesOptions extends Omit<
  WithProjectResourcesOptions,
  'areaLayers'
> {
  /** The deployment whose coordinator holds the installation lock and whose area layers hold the ledger. */
  deployment: Pick<ProjectDeployment, 'areaLayers' | 'coordinator' | 'username'>;
  /** Receives the installation plan before installation starts. */
  onPlan: PublicationResourcesOptions['onPlan'];
  /** Checks the credentials that the revision's secret declarations select. */
  credentials: CredentialClient;
  /** Preview and apply deployment metadata migrations during an upgrade. Ordinary publication omits this. */
  upgrade?: ResourceStateUpgrade;
}

/** The publication installation that adopts the tables `adoption` approves. */
export type PublicationInstall = (
  adoption: AdoptionApproval,
) => NonNullable<PublishDraftOptions['install']>;

/**
 * Opens an installer for the deployment, as {@link withProjectResources}
 * does, and passes `fn` the publication installation that runs it under the
 * deployment's installation lock, held by this process for the user.
 */
export function withPublicationResources<T>(
  options: WithPublicationResourcesOptions,
  fn: (install: PublicationInstall) => Promise<T>,
): Promise<T> {
  const { deployment } = options;
  return fn(
    (adoption) => (directory, signal, mode) =>
      withProjectResources(
        {
          db: options.db,
          areaLayers:
            mode === 'plan' && options.upgrade !== undefined
              ? options.upgrade.previewLayers
              : deployment.areaLayers,
          onProgress: options.onProgress,
          signal,
        },
        (installer) => {
          const lock = coordinatorInstallLock({
            coordinator: deployment.coordinator,
            deployment: installer.deployment,
            holder: installationHolder(deployment.username),
          });
          return publicationResources({
            installer,
            lock: {
              async acquire(signal) {
                const tenure = await lock.acquire(signal);
                try {
                  await options.upgrade?.apply(AbortSignal.any([signal, tenure.signal]));
                  return tenure;
                } catch (error) {
                  await tenure.release();
                  throw error;
                }
              },
            },
            onPlan: options.onPlan,
            credentials: options.credentials,
            adoption,
          })(directory, signal, mode);
        },
      ),
  );
}
