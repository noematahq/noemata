import { randomUUID } from 'node:crypto';
import { deploymentSettingsFile, isDeploymentSettingsPath } from '@noemata/cwd/deployment/settings';
import { upgradeFileStoreSchema } from '@noemata/clickhouse/fs/file_store_schema_upgrade.ts';
import type { PublicationInstallation } from '@noemata/cwd/deployment/publication';
import {
  storedRevisionInstallation,
  type PublicationResourcesOptions,
} from '@noemata/clickhouse/shared/db/resources/publication_resources.ts';
import { coordinatorInstallLock } from '@noemata/clickhouse/shared/db/resources/resource_install_lock.ts';
import { CoordinationNotInitializedError } from '@noemata/std/coordination/coordination_errors.ts';
import { StaleDeploymentError } from '@noemata/cwd/deployment/errors';
import { DeploymentPlan } from '@noemata/cwd/deployment/plan';
import type { DeploymentRevision } from '@noemata/cwd/deployment/revision';
import { PlannedDeploymentLayer } from '@noemata/cwd/file_layer/planned_deployment';
import { checkoutLayer } from '@noemata/cwd/host/checkout_layer';
import { isTombstone } from '@noemata/cwd/file_layer/tree';
import { listDraft } from '@noemata/cwd/deployment/list_draft';
import { FileStoreWorkingDirectory } from '@noemata/cwd/file_store';
import {
  listStoreWorkingFiles,
  storeWorkingFilesLayer,
} from '@noemata/cwd/file_store/store_working_files';
import type { DeploymentHistory } from '@noemata/cwd/deployment/history';
import type { File, FileEntry } from '@noemata/cwd/file_system';
import type { Logger } from '@noemata/telemetry/logger';
import type { Project } from '@noemata/project-config/project_config.ts';
import { SERVED_SCHEMA_VERSIONS } from '@noemata/cwd/deployment/schema_version';
import { revisionSchemaOf } from '@noemata/deployment/schema_versions/revision_schema.ts';
import {
  validatePublication,
  type PublicationCheckReport,
} from '@noemata/deployment/publication/validate_publication.ts';
import { clickhouseSQLDriver } from '@noemata/clickhouse/shared/db/clickhouse_sql_driver.ts';
import { resourceChecksOf } from '@noemata/frames/shared/db/resources/check_resources.ts';
import { listFrameStoreFiles } from '@noemata/frames/shared/store/open_layered_frame_store.ts';
import type { CredentialClient } from '@noemata/secrets/shared/credential_client.ts';
import type { AdoptionPolicy } from '../../resource/confirm_adoption.ts';
import { resourceReport } from '../../resource/report_resources.ts';
import { installationHolder, withProjectResources } from '../../resource/with_project_resources.ts';
import { checkoutDraft } from '../../checkout/checkout_draft.ts';
import { withProjectDB } from '../db/project_db.ts';
import { projectCredentialClient } from '../../secret/read_credential_statuses.ts';
import { UPGRADE_SCRIPTS } from '../../upgrade/migration_registry.ts';
import { projectSettings } from './project_deployment_settings.ts';
import { deriveDeploymentName } from './deployment_name.ts';
import { SchemaNewerThanBinaryError } from './deployment_errors.ts';
import { ensureSessionTable } from './ensure_session_table.ts';
import { withProjectDeployment, type ProjectDeployment } from './with_project_deployment.ts';

/** How long a waiting initialization sleeps between marker reads while another applies the schema. */
const SCHEMA_WAIT_MS = 2_000;

const INITIAL_REVISION_MESSAGE = 'Initial revision';

export type DeploymentInitialization =
  | { initialized: { revision: DeploymentRevision; files: number } }
  | { current: { revision: DeploymentRevision } }
  | LostHead
  | InvalidInitialRevision;

/** Generation 0 validation found errors, and initialization published nothing. */
interface InvalidInitialRevision {
  invalid: {};
}

/**
 * The deployment has no head, but stored revisions require explicit recovery.
 * Initialization stops and names the revision to restore.
 */
interface LostHead {
  lost: {
    /** The stored revision with the highest generation and newest ID among equals. */
    revision: DeploymentRevision;
    /** How many revision files the store holds. */
    stored: number;
  };
}

export interface InitializeDeploymentOptions {
  project: Project;
  logger: Logger;
  signal: AbortSignal;
  /** The noemata version recorded on the revision. */
  version: string;
  /** Reports the validation findings of generation 0 before installation starts. */
  onChecked?(report: PublicationCheckReport): Promise<void>;
  /** Approves the existing tables without an owner comment that generation 0 adopts. */
  adoption: AdoptionPolicy;
}

/**
 * Creates generation 0 with its resources installed, or returns an existing
 * served revision without changing deployment storage. New deployment creation
 * prepares session storage, coordination, and the file-store schema. A missing
 * head requires recovery when remote revisions or local generations above 0 exist.
 * Validates generation 0 with the checks used by `noemata publish`. If
 * validation finds errors, initialization reports them without publishing.
 * Generation 0 adopts a table without an owner comment only when
 * `options.adoption` approves it.
 */
export async function initializeDeployment(
  options: InitializeDeploymentOptions,
): Promise<DeploymentInitialization> {
  return prepareProjectDeployment(options, true);
}

/** Prepares deployment schema and storage, initializing generation 0 when no head exists. */
export async function prepareDeployment(
  options: InitializeDeploymentOptions,
): Promise<DeploymentInitialization> {
  return prepareProjectDeployment(options, false);
}

async function prepareProjectDeployment(
  options: InitializeDeploymentOptions,
  attachExisting: boolean,
): Promise<DeploymentInitialization> {
  const { project, logger, signal, version, onChecked, adoption } = options;
  return withProjectDB({ project, logger }, async (db) => {
    return withProjectDeployment({ db, reads: 'serving', signal }, async (deployment) => {
      if (attachExisting) {
        try {
          const head = await deployment.history.headID(signal);
          if (head !== null) {
            return { current: { revision: await deployment.history.revision(head, signal) } };
          }
        } catch (error) {
          if (!CoordinationNotInitializedError.is(error)) {
            throw error;
          }
        }
      }
      await ensureSessionTable({ db, signal });
      await deployment.ensureCoordination(signal);
      await upgradeDeploymentStorage(deployment, logger, signal);
      const planned = await planInitialization({ project, deployment, version, signal });
      if (!('plan' in planned)) {
        return planned;
      }
      const { plan } = planned;
      const credentials = projectCredentialClient(db);
      const checks = await validateInitialRevision(
        planned,
        deriveDeploymentName(project.config, project.worktreeName),
        credentials,
        signal,
      );
      await onChecked?.(checks);
      if (!checks.ok) {
        return { invalid: {} };
      }
      const publish = async (
        resources: PublicationResourcesOptions,
      ): Promise<DeploymentInitialization> => {
        // No installation exists before activation.
        const installation: { current: PublicationInstallation | null } = { current: null };
        try {
          const revision = await deployment.history.publish(plan, signal, async (signal) => {
            installation.current = await storedRevisionInstallation(
              resources,
              deployment.history,
              plan.revision.id,
              signal,
            );
            await installation.current.activate(signal);
          });
          if (deployment.fileStore === null) {
            await checkoutDraft(project.dir, signal).settle(
              { published: plan.tree(), deleted: [], revision: { at: plan.revision.id } },
              signal,
            );
          }
          await installation.current?.settle(signal);
          return { initialized: { revision, files: plan.tree().length } };
        } finally {
          await installation.current?.release();
        }
      };
      const report = resourceReport({
        detail: logger.isLogLevelEnabled('debug') ? 'objects' : 'count',
      });
      let succeeded = false;
      try {
        const initialized = await adoption.run((approval) =>
          withProjectResources(
            { db, areaLayers: deployment.areaLayers, onProgress: report.progress, signal },
            (installer) =>
              publish({
                installer,
                lock: coordinatorInstallLock({
                  coordinator: deployment.coordinator,
                  deployment: installer.deployment,
                  holder: installationHolder(deployment.username),
                }),
                onPlan: report.plan,
                credentials,
                adoption: approval,
              }),
          ),
        );
        succeeded = true;
        return initialized;
      } catch (error) {
        if (!StaleDeploymentError.is(error)) {
          throw error;
        }
        const raced = await deployment.history.headID(signal);
        if (raced === null) {
          throw error;
        }
        const revision = await deployment.history.revision(raced, signal);
        return { current: { revision } };
      } finally {
        // Ends the spinner before the caller reports the initialized revision.
        report.finish(succeeded);
      }
    });
  });
}

export type InitializationPlan =
  PlannedInitialization | { current: { revision: DeploymentRevision } } | LostHead;

interface PlannedInitialization {
  plan: DeploymentPlan;
  /** Sorted paths of local files excluded from generation 0. */
  local: readonly string[];
  /** Reads adopted file contents referenced by hash in the plan. */
  contents: Pick<DeploymentHistory, 'read'>;
}

/**
 * Plans generation 0 when the head read before the files are listed is
 * absent. The plan expects no head, so an initialization that publishes
 * between that read and the publication makes this plan stale rather than
 * its parent: the files listed here are older than that revision and must
 * not follow it. Stored remote revisions require explicit recovery, including
 * generation 0. Local generation 0 can be rebuilt from disk; later revisions
 * require recovery.
 */
export async function planInitialization(options: {
  project: Project;
  deployment: ProjectDeployment;
  version: string;
  signal: AbortSignal;
}): Promise<InitializationPlan> {
  const { project, deployment, version, signal } = options;
  const head = await deployment.history.headID(signal);
  if (head !== null) {
    return { current: { revision: await deployment.history.revision(head, signal) } };
  }
  const stored = await deployment.history.storedRevisions(signal);
  const lost = latestStoredRevision(stored);
  if (lost !== null && (deployment.fileStore !== null || lost.generation > 0)) {
    return { lost: { revision: lost, stored: stored.length } };
  }
  const base = await deployment.history.snapshotAt(null, signal);
  const [{ content, ...adopted }, settings] = await Promise.all([
    adoptedContent(project, deployment, signal),
    projectSettings(project),
  ]);
  return {
    ...adopted,
    plan: new DeploymentPlan({
      base,
      // A draft on disk holds a settings file; the plan records the current settings.
      content: [
        ...content.filter(({ path }) => !isDeploymentSettingsPath(path)),
        deploymentSettingsFile(settings),
      ],
      author: { name: deployment.username, username: deployment.username },
      message: INITIAL_REVISION_MESSAGE,
      noemataVersion: version,
      schema: revisionSchemaOf(SERVED_SCHEMA_VERSIONS.newest),
      // This build wrote and validated the files, so its migrations are already applied.
      migrations: UPGRADE_SCRIPTS.map(({ id }) => id),
    }),
  };
}

/**
 * The stored revision with the highest generation and newest UUIDv7 among
 * equals, or `null` when no revision is stored.
 */
function latestStoredRevision(revisions: readonly DeploymentRevision[]): DeploymentRevision | null {
  let latest: DeploymentRevision | null = null;
  for (const revision of revisions) {
    if (
      latest === null ||
      revision.generation > latest.generation ||
      (revision.generation === latest.generation && revision.id > latest.id)
    ) {
      latest = revision;
    }
  }
  return latest;
}

/** Applies the store's schema, or waits for the initialization that is; a disk deployment has none. */
export async function upgradeDeploymentStorage(
  deployment: ProjectDeployment,
  logger: Logger,
  signal: AbortSignal,
): Promise<void> {
  const { fileStore } = deployment;
  if (fileStore === null) {
    return;
  }
  const outcome = await upgradeFileStoreSchema({
    wd: new FileStoreWorkingDirectory({ fileStore }),
    target: fileStore.schemaTarget,
    apply: () => fileStore.ensureSchema(),
    coordinator: deployment.coordinator,
    holder: `noemata-cli:${randomUUID()}`,
    logger,
    signal,
    waitMs: SCHEMA_WAIT_MS,
  });
  if ('outdated' in outcome) {
    throw new SchemaNewerThanBinaryError(outcome.outdated.applied);
  }
}

/**
 * Validates the planned generation 0 files with the checks used by
 * `noemata publish`. References to local files are reported as local.
 */
async function validateInitialRevision(
  { plan, contents, local }: PlannedInitialization,
  deployment: string,
  credentials: CredentialClient,
  signal: AbortSignal,
): Promise<PublicationCheckReport> {
  const directory = await listFrameStoreFiles(
    [new PlannedDeploymentLayer(plan, contents)],
    null,
    signal,
  );
  const { report } = await validatePublication({
    directory,
    local,
    resources: resourceChecksOf(clickhouseSQLDriver, deployment),
    credentials,
    only: null,
    draft: null,
    signal,
  });
  return report;
}

/**
 * Returns generation 0's files, local file paths it excludes, and a reader
 * for the files. An empty store starts from the disk checkout. Existing store
 * files remain in their namespaces until generation 0 is published.
 */
async function adoptedContent(
  project: Project,
  deployment: ProjectDeployment,
  signal: AbortSignal,
): Promise<Omit<PlannedInitialization, 'plan'> & { content: (File | FileEntry)[] }> {
  const { fileStore } = deployment;
  if (fileStore !== null) {
    const { published, local } = await listStoreWorkingFiles(fileStore, signal);
    if (published.length > 0 || local.length > 0) {
      return {
        content: published,
        local,
        // The revisions do not hold the working files until generation 0 is published.
        contents: storeWorkingFilesLayer(fileStore),
      };
    }
  }
  const disk = checkoutDraft(project.dir, signal);
  const { published, local } = await listDraft(checkoutLayer(disk), signal);
  const entries: FileEntry[] = [...published.values()].flatMap((entry) =>
    isTombstone(entry) ? [] : [{ path: entry.path, hash: entry.hash }],
  );
  const read = await disk.read(entries, signal);
  const content = read.map((result) => {
    if ('error' in result) {
      throw result.error;
    }
    return result.file;
  });
  return { content, local, contents: disk };
}
