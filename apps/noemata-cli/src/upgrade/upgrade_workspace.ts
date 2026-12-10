import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { isLocalPath } from '@noemata/cwd/file_store/local_path';
import type { Project } from '@noemata/project-config/project_config.ts';
import type { Logger } from '@noemata/telemetry/logger';
import type { File } from '@noemata/cwd/file_system';
import { HostWorkingDirectory } from '@noemata/cwd/host/working_directory';
import { DeploymentLayer } from '@noemata/cwd/file_layer/deployment';
import { readDraftState } from '@noemata/cwd/deployment/draft_state';
import { checkoutLayer } from '@noemata/cwd/host/checkout_layer';
import { deploymentSettingsFile, isDeploymentSettingsPath } from '@noemata/cwd/deployment/settings';
import { layerDraft } from '@noemata/cwd/deployment/publication';
import {
  publishDeployment,
  type PublishDeploymentResult,
} from '@noemata/deployment/publication/publish_deployment.ts';
import {
  validatePublication,
  type PublicationCheckReport,
} from '@noemata/deployment/publication/validate_publication.ts';
import { listFrameStoreFiles } from '@noemata/frames/shared/store/open_layered_frame_store.ts';
import { resourceChecksOf } from '@noemata/frames/shared/db/resources/check_resources.ts';
import { clickhouseSQLDriver } from '@noemata/clickhouse/shared/db/clickhouse_sql_driver.ts';
import { TableAdoptionRequiredError } from '@noemata/clickhouse/shared/db/resources/resource_install_errors.ts';
import type { AdoptionApproval } from '@noemata/clickhouse/shared/db/resources/resource_installer.ts';
import { FileWorkflowStore } from '@noemata/workflows/server/store/file_workflow_store.ts';
import { SERVED_SCHEMA_VERSIONS } from '@noemata/cwd/deployment/schema_version';
import { withHash } from '@noemata/cwd/file_system';
import { projectSettingsOf } from '../project/deployment/project_deployment_settings.ts';
import { withProjectDB } from '../project/db/project_db.ts';
import { withProjectDeployment } from '../project/deployment/with_project_deployment.ts';
import { upgradeDeploymentStorage } from '../project/deployment/initialize_deployment.ts';
import { ensureSessionTable } from '../project/deployment/ensure_session_table.ts';
import { projectCredentialClient } from '../secret/read_credential_statuses.ts';
import { withPublicationResources } from '../resource/with_project_resources.ts';
import { resourceReport, resourceReviewKey } from '../resource/report_resources.ts';
import type { AdoptionPolicy } from '../resource/confirm_adoption.ts';
import { resolveProjectIntegrations } from '../init/integration_contributions.ts';
import { corePackEntries } from '../init/core_pack.ts';
import { framePackEntry } from '../init/apply_integrations.ts';
import { checkoutDraft } from '../checkout/checkout_draft.ts';
import { writeServiceConfigs } from '../services/write_service_configs.ts';
import { getProjectPaths } from '../project/project_paths.ts';
import { writeProjectSchemas } from '../project/schema/write_schemas.ts';
import { getCliVersion } from '../version.ts';
import { ROW_TRIGGERS_MIGRATION } from './migrations/0004_row_triggers.ts';
import { DETECTOR_ROLLUPS_MIGRATION } from './migrations/0006_detector_rollups.ts';
import { FRAME_VOCABULARY_MIGRATION } from './migrations/0005_frame_vocabulary/files.ts';
import {
  assertWorkflowsStopped,
  discardInitializationProgress,
  initializingWorkflows,
} from './workflow_drain.ts';
import { stageResourceState } from './resource_state.ts';
import { migrateFiles, UPGRADE_SCRIPTS } from './migration_registry.ts';
import { readUpgradeFiles, stageUpgradeFiles } from './staged_files.ts';
import { localSourceVersion, ambiguousSourceVersion } from './local_source_version.ts';
import { upgradeProjectConfig } from './migrations/0001_project_config.ts';
import { assertUpgradeableLayouts } from './legacy_layouts.ts';
import { UpgradeError } from './upgrade_errors.ts';
import { upgradeDiff, upgradeSummary, type UpgradeReview } from './upgrade_review.ts';

export interface UpgradeWorkspaceOptions {
  project: Project;
  logger: Logger;
  dryRun: boolean;
  verbose: boolean;
  /** A null message clears the status before a diagnostic or review. */
  onStatus(message: string | null): void;
  confirmWorkflowsStopped: boolean;
  /**
   * Approves the existing tables without an owner comment that the upgrade
   * adopts. The upgrade decides during its planning pass, before it writes.
   */
  adoption: AdoptionPolicy;
  signal: AbortSignal;
  /**
   * Reports validation findings. `staged` holds the workspace paths whose
   * validated contents differ from the files on disk.
   */
  onChecked(report: PublicationCheckReport, staged: ReadonlySet<string>): Promise<void>;
  /** Reports the proposed publication and pending local scripts before deployment writes. */
  onPlanned(
    result: PublishDeploymentResult,
    localScripts: readonly string[],
    review: UpgradeReview,
  ): void;
  /** Approves the displayed candidate before any workspace or deployment writes. */
  confirm(): Promise<boolean>;
}

/** Reviews and publishes the migrated workspace using the current user's credentials. */
export async function upgradeWorkspace(
  options: UpgradeWorkspaceOptions,
): Promise<{ shared: string[]; local: string[]; applied: boolean }> {
  const { project, logger, dryRun, signal, onChecked } = options;
  const configPath = path.join(project.dir, 'noemata.json');
  const configBefore = await fs.readFile(configPath, 'utf8');
  const configAfter = upgradeProjectConfig(configBefore);
  const { integrations, enabled, problems } = await resolveProjectIntegrations(project);
  if (problems.length > 0) {
    throw new UpgradeError(problems.map(({ id, reason }) => `${id}: ${reason}`).join('\n'));
  }
  const packs = [
    ...corePackEntries(),
    ...enabled.flatMap((integration) => framePackEntry(integration)),
  ];
  const completed = await readLocalMigrations(project.dir);
  // Reject a newer workspace before opening deployment storage.
  migrateFiles([], completed, SERVED_SCHEMA_VERSIONS.newest);
  return withProjectDB({ project, logger }, (db) =>
    withProjectDeployment({ db, reads: 'publishing', signal }, async (deployment) => {
      const { history } = deployment;
      const draft = checkoutDraft(project.dir, signal);
      const state = await readDraftState({ draft, history, signal });
      const snapshot = state.base;
      const revision = snapshot.revision;
      migrateFiles([], revision.migrations ?? [], revision.schema_version);
      // Written once this build accepts the workspace and the deployment, so
      // editors check repairs to the reported files against this build.
      await writeProjectSchemas(getProjectPaths(project), integrations);
      const [beforeShared, beforeLocal] = await Promise.all([
        readUpgradeFiles(
          new DeploymentLayer({ history, revision: { pinned: { id: revision.id } } }),
          signal,
        ),
        readUpgradeFiles(checkoutLayer(draft), signal),
      ]);
      assertUpgradeableLayouts(beforeShared);
      assertUpgradeableLayouts(beforeLocal);
      const layered = await layerDraft({
        draft,
        history,
        state,
        conflicts: 'ours',
        contents: null,
        signal,
      });
      if (layered.conflicts.length > 0) {
        throw new UpgradeError(
          `Workspace conflicts with the deployment:\n${layered.conflicts.map(({ path }) => path).join('\n')}\nResolve these paths with noemata resolve, then retry the upgrade.`,
        );
      }
      const read = await layered.directory.contents.read(
        [...layered.directory.tree.entries.values()],
        signal,
      );
      // The upgrade publishes the settings of the current project config.
      const candidate = [
        ...read.filter(({ path }) => !isDeploymentSettingsPath(path)),
        deploymentSettingsFile(projectSettingsOf(project.config, enabled)),
        ...beforeLocal.filter(({ path }) => isLocalPath(path)),
      ];
      const localVersion = await localSourceVersion(history, revision, completed, signal);
      const bases = state.bases;
      const sharedHashes = new Map(beforeShared.map((file) => [file.path, file.hash]));
      const sources = new Map(
        candidate.map((file) => {
          const source = (schemaVersion: number, migrations: readonly string[]) =>
            [file.path, { schemaVersion, migrations }] as const;
          if (file.hash === sharedHashes.get(file.path)) {
            return source(revision.schema_version, revision.migrations ?? []);
          }
          if (!revision.migrations?.includes(ROW_TRIGGERS_MIGRATION)) {
            return source(localVersion, completed);
          }
          const sharedHash = sharedHashes.get(file.path);
          // An unchanged base hash does not distinguish edits made before or after the shared migration.
          if (!bases.has(file.path) || bases.get(file.path) === sharedHash) {
            return source(
              ambiguousSourceVersion(file, localVersion, revision.schema_version),
              completed,
            );
          }
          return source(localVersion, completed);
        }),
      );
      await using local = await stageUpgradeFiles({
        files: candidate,
        publicationBase: beforeShared,
        completed,
        schemaVersion: localVersion,
        sources,
        workspace: project.dir,
        packs,
        signal,
      });
      const sharedFiles = local.files.filter(({ path }) => !isLocalPath(path));
      const sharedChanges = changedPaths(beforeShared, sharedFiles);
      const localChanges = changedPaths(beforeLocal, local.files);
      if (configAfter !== configBefore) {
        localChanges.push('noemata.json');
      }

      const credentials = projectCredentialClient(db);
      const resourceChecks = resourceChecksOf(clickhouseSQLDriver, snapshot.deployment);
      const directory = await listFrameStoreFiles([checkoutLayer(local.draft)], null, signal);
      options.onStatus('Validating workspace');
      const { report: localReport } = await validatePublication({
        directory,
        local: [],
        resources: resourceChecks,
        credentials,
        only: null,
        draft: null,
        signal,
      });
      const staged = new Set(localChanges);
      await onChecked(localReport, staged);
      if (!localReport.ok) {
        throw new UpgradeError(
          'Workspace validation failed. Resolve the reported files and run `noemata upgrade` again.',
        );
      }
      const workflowStore = new FileWorkflowStore({
        layers: deployment.areaLayers,
        retention: project.config.workflows,
        signal,
      });
      const workflowMigrations = [FRAME_VOCABULARY_MIGRATION, DETECTOR_ROLLUPS_MIGRATION];
      const localWorkflows = beforeLocal.filter(
        ({ path }) => isLocalPath(path) && /\.workflows(?:\.overrides)?\.json$/.test(path),
      );
      let workflowChanges = false;
      /** Whether the upgrade can change workflow definitions or saved workflow state. */
      const changesWorkflows = () =>
        workflowChanges ||
        workflowMigrations.some((id) => !revision.migrations?.includes(id)) ||
        (localWorkflows.length > 0 && workflowMigrations.some((id) => !completed.includes(id)));
      const checkWorkflowsStopped = async () => {
        if (changesWorkflows()) {
          await assertWorkflowsStopped({
            files: [...beforeShared, ...localWorkflows],
            store: workflowStore,
            confirmWorkflowsStopped: options.confirmWorkflowsStopped,
          });
        }
      };
      const resourceState = await stageResourceState(deployment.areaLayers, signal);
      const assertInputsUnchanged = async () => {
        const [current, config, head, currentBases] = await Promise.all([
          readUpgradeFiles(checkoutLayer(draft), signal),
          fs.readFile(configPath, 'utf8'),
          history.headID(signal),
          draft.bases(signal),
        ]);
        if (head !== revision.id) {
          throw new UpgradeError(
            'The deployment changed after planning. Run noemata upgrade again to review the new plan.',
          );
        }
        if (
          changedPaths(beforeLocal, current).length > 0 ||
          config !== configBefore ||
          JSON.stringify([...bases].sort()) !== JSON.stringify([...currentBases].sort())
        ) {
          throw new UpgradeError(
            'Workspace files changed after planning. Run noemata upgrade again to review the new plan.',
          );
        }
      };
      await assertInputsUnchanged();
      let applied = false;
      let publishedRevision = revision.id;
      const report = resourceReport({
        detail: options.verbose ? 'steps' : 'count',
        spinner: false,
      });
      let reviewedResources: string | null = null;
      await withPublicationResources(
        {
          db,
          deployment,
          credentials,
          onPlan: (plan, retiring) => {
            const current = resourceReviewKey(plan, retiring);
            if (reviewedResources !== null && current !== reviewedResources) {
              throw new UpgradeError(
                'Resource steps changed after review. Run noemata upgrade again to review the new plan.',
              );
            }
            if (reviewedResources === null) {
              options.onStatus(null);
              report.plan(plan, retiring);
            }
            reviewedResources = current;
          },
          onProgress: (progress) => {
            if (options.verbose) {
              report.progress(progress);
            } else {
              options.onStatus('Installing deployment resources');
            }
          },
          signal,
          upgrade: {
            previewLayers: resourceState.previewLayers,
            apply: async (signal) => {
              await assertInputsUnchanged();
              await checkWorkflowsStopped();
              await resourceState.apply(signal);
            },
          },
        },
        async (install) => {
          const publish = (dryRun: boolean, adoption: AdoptionApproval) =>
            publishDeployment({
              draft: local.draft,
              history,
              migrations: UPGRADE_SCRIPTS.map(({ id }) => id),
              refreshSchema: true,
              author: { name: deployment.username, username: deployment.username },
              message: 'Upgrade workspace compatibility',
              noemataVersion: getCliVersion(),
              dryRun,
              bumpRequiredVersion: true,
              validate: true,
              resourceChecks,
              credentials,
              workflowStore,
              onPlan: async (plan) => {
                await assertInputsUnchanged();
                if (plan.served.id !== revision.id) {
                  throw new UpgradeError(
                    'The deployment changed while planning the upgrade. Run `noemata upgrade` again.',
                  );
                }
              },
              onChecked: (report) => onChecked(report, staged),
              install: install(adoption),
              signal,
            });
          const planned = await options.adoption
            .run((adoption) => publish(true, adoption))
            .catch((error: unknown) => {
              throw TableAdoptionRequiredError.is(error)
                ? new UpgradeError(error.message, { cause: error })
                : error;
            });
          assertPublication(planned);
          workflowChanges = (planned.workflows?.changes.length ?? 0) > 0;
          const initializing = changesWorkflows() ? await initializingWorkflows(workflowStore) : [];
          const workspaceBefore = [
            ...beforeLocal,
            withHash({ path: 'noemata.json', contents: { string: configBefore } }),
          ];
          const workspaceAfter = [
            ...local.files,
            withHash({ path: 'noemata.json', contents: { string: configAfter } }),
          ];
          options.onPlanned(
            planned,
            UPGRADE_SCRIPTS.filter(({ id }) => !completed.includes(id)).map(({ id }) => id),
            {
              publicationSummary: upgradeSummary(beforeShared, sharedFiles),
              workspaceSummary: upgradeSummary(workspaceBefore, workspaceAfter),
              publicationDiff: upgradeDiff(beforeShared, sharedFiles),
              workspaceDiff: upgradeDiff(workspaceBefore, workspaceAfter),
              initializing: initializing.map(({ position }) => position.workflowRef),
            },
          );
          // A dry run refuses unconfirmed runners as the upgrade does, after
          // the plan is shown and before the upgrade asks for approval.
          await checkWorkflowsStopped();
          if (dryRun || !(await options.confirm())) {
            return;
          }
          options.onStatus('Applying upgrade and publishing workspace');
          await assertInputsUnchanged();
          await checkWorkflowsStopped();
          // Storage changes are idempotent and can survive a failed head swap.
          await ensureSessionTable({ db, signal });
          await deployment.ensureCoordination(signal);
          await upgradeDeploymentStorage(deployment, logger, signal);
          if (changesWorkflows()) {
            await discardInitializationProgress(workflowStore, signal);
          }
          const published = await publish(false, options.adoption.approval);
          assertPublication(published);
          applied = true;
          if ('published' in published.publication) {
            publishedRevision = published.publication.published.revision.id;
          }
          if (published.deletions?.failed.length) {
            throw new UpgradeError(
              `Upgrade published, but workflow retirement failed: ${published.deletions.failed.map(({ ref }) => ref).join(', ')}. Check workflow state before retrying.`,
            );
          }
        },
      );
      if (applied) {
        const disk = new HostWorkingDirectory({ cwd: project.dir });
        const before = new Map(beforeLocal.map((file) => [file.path, file]));
        const after = new Map(local.files.map((file) => [file.path, file]));
        if (configBefore !== configAfter) {
          before.set(
            'noemata.json',
            withHash({ path: 'noemata.json', contents: { string: configBefore } }),
          );
          after.set(
            'noemata.json',
            withHash({ path: 'noemata.json', contents: { string: configAfter } }),
          );
        }
        const results = await disk.bulk(
          localChanges.map((path) => {
            const old = before.get(path);
            const next = after.get(path);
            const condition = old === undefined ? { ifAbsent: {} } : { ifMatch: old.hash };
            return next === undefined
              ? { delete: { path, condition: { ifMatch: old!.hash } } }
              : { write: { ...next, condition } };
          }),
          false,
          signal,
        );
        const errors = results.flatMap((result) => ('error' in result ? [result.error] : []));
        if (errors.length > 0) {
          throw new AggregateError(
            errors,
            'The deployment was upgraded, but some workspace files changed during the upgrade. Run `noemata upgrade` again.',
          );
        }
        const sharedByPath = new Map(sharedFiles.map((file) => [file.path, file]));
        await draft.settle(
          {
            revision: { moved: { from: revision.id, to: publishedRevision } },
            published: local.files.filter(
              (file) => sharedByPath.get(file.path)?.hash === file.hash,
            ),
            deleted: sharedChanges.filter((path) => !sharedByPath.has(path) && !after.has(path)),
          },
          signal,
        );
        await local.recordPackBases(project.dir);
        await writeServiceConfigs(project);
        const stateDir = path.join(project.dir, '.data');
        await fs.mkdir(stateDir, { recursive: true });
        const state = path.join(stateDir, 'upgrade.json');
        const temporary = `${state}.${randomUUID()}.tmp`;
        try {
          await fs.writeFile(
            temporary,
            `${JSON.stringify({ migrations: UPGRADE_SCRIPTS.map(({ id }) => id) }, null, 2)}\n`,
          );
          await fs.rename(temporary, state);
        } finally {
          await fs.rm(temporary, { force: true });
        }
      }
      return { shared: sharedChanges, local: localChanges, applied };
    }),
  );
}

function assertPublication(result: PublishDeploymentResult): void {
  if (result.workflows?.issues.length) {
    throw new UpgradeError(
      `Workflow comparison failed; resolve these files before upgrading:\n${result.workflows.issues.map(({ path, message }) => `${path}: ${message}`).join('\n')}`,
    );
  }
  if ('invalid' in result.publication || 'conflicted' in result.publication) {
    throw new UpgradeError(
      'Deployment validation failed. Repair the reported files in this workspace, then run `noemata upgrade` again to review the publication.',
    );
  }
}

function changedPaths(before: readonly File[], after: readonly File[]): string[] {
  const old = new Map(before.map((file) => [file.path, file.hash]));
  const next = new Map(after.map((file) => [file.path, file.hash]));
  return [...new Set([...old.keys(), ...next.keys()])]
    .filter((path) => old.get(path) !== next.get(path))
    .sort();
}

async function readLocalMigrations(directory: string): Promise<string[]> {
  try {
    const value: unknown = JSON.parse(
      await fs.readFile(path.join(directory, '.data/upgrade.json'), 'utf8'),
    );
    if (
      typeof value === 'object' &&
      value !== null &&
      'migrations' in value &&
      Array.isArray(value.migrations) &&
      value.migrations.every((id): id is string => typeof id === 'string')
    ) {
      return value.migrations;
    }
    throw new UpgradeError(
      'Invalid .data/upgrade.json; restore the workspace migration record before upgrading.',
    );
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') {
      return [];
    }
    throw error;
  }
}
