import * as clack from '@clack/prompts';
import type { CommandContext } from '@noemata/commands/command.ts';
import { CommandFailedError } from '@noemata/commands/command_failed_error.ts';
import type { CommandIO } from '@noemata/commands/command_io.ts';
import { runPhasedCommand } from '@noemata/commands/command_phases.ts';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import {
  RequiredVersionBumpRefusedError,
  DeploymentNotInitializedError,
  DeploymentHeadExistsError,
  UnsupportedSchemaVersionError,
  StaleDeploymentError,
} from '@noemata/cwd/deployment/errors';
import { FileNotFoundError } from '@noemata/cwd/file_system';
import { FileStoreNotInitializedError } from '@noemata/cwd/file_store';
import { CoordinationNotInitializedError } from '@noemata/std/coordination/coordination_errors.ts';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import {
  MissingResourceGrantsError,
  ResourceDeclarationsError,
  UnsupportedResourcesError,
  ResourceInstallLockedError,
  ResourceObjectConflictError,
  ResourceInstallLockLostError,
  TableAdoptionRequiredError,
  resourceStepFailures,
} from '@noemata/clickhouse/shared/db/resources/resource_install_errors.ts';
import { NO_ADOPTIONS } from '@noemata/clickhouse/shared/db/resources/resource_installer.ts';
import { deploymentSettingsFile } from '@noemata/cwd/deployment/settings';
import type { DraftFileLayer } from '@noemata/cwd/file_layer';
import { SubstitutedDraftLayer } from '@noemata/cwd/file_layer/substituted_draft';
import { publicationResponse } from '@noemata/deployment/publication/publication_response.ts';
import { publishCommand } from '@noemata/deployment/publication/publish_command.ts';
import { publishDeployment } from '@noemata/deployment/publication/publish_deployment.ts';
import { serializeResourcePlan } from '@noemata/deployment/publication/serialize_resource_plan.ts';
import { resourceChecksOf } from '@noemata/frames/shared/db/resources/check_resources.ts';
import { clickhouseSQLDriver } from '@noemata/clickhouse/shared/db/clickhouse_sql_driver.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import type {
  PublishOptions,
  PublishResponse,
} from '@noemata/specs/api/deployment/deployment_specs.ts';
import type { PublicationResourcePlan } from '@noemata/specs/api/deployment/publication_plans.ts';
import { FileWorkflowStore } from '@noemata/workflows/server/store/file_workflow_store.ts';
import {
  projectSettingsOf,
  writeProjectSettingsFile,
} from '../project/deployment/project_deployment_settings.ts';
import { resolveProjectIntegrations } from '../init/integration_contributions.ts';
import { deriveDeploymentName } from '../project/deployment/deployment_name.ts';
import { runCLICommand } from '../run_cli_command.ts';
import { checkoutDraft } from '../checkout/checkout_draft.ts';
import { withProjectDeployment } from '../project/deployment/with_project_deployment.ts';
import { resourceReport } from '../resource/report_resources.ts';
import { withPublicationResources } from '../resource/with_project_resources.ts';
import { FileStoreAuthError, NoFileStoreError } from '../project/db/project_file_store_errors.ts';
import { ProjectDBUnavailableError } from '../project/db/project_db_errors.ts';
import { resolveProject } from '../project/resolve_project.ts';
import { fetchHint } from '../checkout/fetch_hint.ts';
import { withProjectDB } from '../project/db/project_db.ts';
import { isMissingEnvError } from '../services/service_start.ts';
import { formatConflicts } from '../checkout/format_conflicts.ts';
import { withInterruptSignal } from '../util/with_interrupt_signal.ts';
import { getCliVersion } from '../version.ts';
import { projectCredentialClient } from '../secret/read_credential_statuses.ts';
import type { CLICommandHost } from '../commands/registered_commands.ts';
import type { CLIPublishOptions } from './cli_publish_spec.ts';
import { restoreDeploymentHead } from './restore_head.ts';
import { describeChange, describeLocalFiles } from './describe_change.ts';
import { reportPublicationChecks } from './report_publication_checks.ts';
import { reportAlertRetirements } from './report_alert_retirements.ts';

/**
 * Runs the shared `publishCommand` for the working directory and returns its
 * publication result.
 *
 * The checkout's disk is its draft. Publication applies changes made since
 * the checkout last fetched or published:
 *
 * - An edited or added file replaces the published file.
 * - A tracked path that was deleted from disk is removed from the tree.
 * - Every other published file is kept, including a file on disk that the
 *   deployment changed since.
 *
 * The command plans with a dry run, prints validation findings and the resource
 * plan, and asks before adopting tables or raising the required Noemata
 * version. Resolve conflicts with `noemata resolve`. The command connects to
 * the deployment without a running server and uses one database context for
 * planning and publication.
 */
export async function publishCheckout(
  project: Project,
  context: CommandContext<CLIPublishOptions, never, CLICommandHost>,
): Promise<PublishResponse> {
  const { args, io, signal } = context;
  const verbose = args.verbose ?? false;
  const logger = verbose ? context.host.logger : SILENT_LOGGER;
  const dryRun = args.dry_run ?? false;
  io.intro(`${dryRun ? 'Publish (dry run)' : 'Publish'}: ${project.name}`);
  try {
    const { fs } = project.config;
    if (!fs) {
      throw new NoFileStoreError('unset');
    }
    const { enabled } = await resolveProjectIntegrations(project);
    const result = await withProjectDB({ project, logger }, (db) =>
      withProjectDeployment({ db, reads: 'publishing', signal }, (deployment) => {
        const credentials = projectCredentialClient(db);
        const report = resourceReport({ detail: verbose ? 'steps' : 'count', spinner: false });
        // An adoption approval repeats the plan; only the first plan prints its findings and resources.
        let reported = false;
        /** Publishes the checkout with `options`, or plans it in a dry run. */
        const publish = async (options: PublishOptions, signal: AbortSignal) => {
          const planning = options.dry_run === true;
          const printing = planning && !reported;
          reported ||= planning;
          // A disk deployment opens no connection for the revision, so nothing has
          // checked the account that the revision is recorded under.
          if (!planning && project.config.db && 'local' in fs) {
            await db.access();
          }
          // A publication writes the project's settings to disk before it reads the
          // draft. A dry run writes nothing, so it reads those settings in place of
          // the file on disk.
          if (!planning) {
            await writeProjectSettingsFile(project, enabled);
          }
          const disk = checkoutDraft(project.dir, signal);
          const draft: DraftFileLayer = planning
            ? new SubstitutedDraftLayer(disk, [
                deploymentSettingsFile(projectSettingsOf(project.config, enabled)),
              ])
            : disk;
          let resources: PublicationResourcePlan | null = null;
          const published = await withPublicationResources(
            {
              db,
              deployment,
              onProgress: (progress) => {
                if (verbose) {
                  report.progress(progress);
                }
              },
              onPlan: (plan, retiring) => {
                resources = serializeResourcePlan(plan, retiring);
                if (printing) {
                  report.plan(plan, retiring);
                }
              },
              credentials,
              signal,
            },
            (install) =>
              publishDeployment({
                draft,
                history: deployment.history,
                author: { name: deployment.username, username: deployment.username },
                message: options.message,
                noemataVersion: getCliVersion(),
                dryRun: planning,
                bumpRequiredVersion: options.bump_required_version ?? false,
                validate: options.validate ?? true,
                resourceChecks: resourceChecksOf(
                  clickhouseSQLDriver,
                  deriveDeploymentName(project.config, project.worktreeName),
                ),
                credentials,
                workflowStore: new FileWorkflowStore({
                  layers: deployment.areaLayers,
                  retention: project.config.workflows,
                  signal,
                }),
                onChecked: printing
                  ? (checks) =>
                      reportPublicationChecks(checks, {
                        workspace: project.dir,
                        remedy: 'Fix them, or re-run with --force.',
                        staged: new Set(),
                      })
                  : undefined,
                install: install(options.adopt_tables === true ? { all: {} } : NO_ADOPTIONS),
                signal,
              }),
          );
          reportAlertRetirements(null, published.deletions, { dryRun: planning });
          return publicationResponse(published, resources);
        };
        return runPhasedCommand(publishCommand, {
          args,
          io,
          signal,
          operations: { reads: { plan: publish }, writes: { publish } },
          onCommit: null,
        });
      }),
    );
    reportPublication(project, result, io, verbose);
    return result;
  } catch (error) {
    throw publicationFailure(error, 'noemata publish');
  }
}

/** Logs the parts of `result` that the command's summary leaves out. */
function reportPublication(
  project: Project,
  result: PublishResponse,
  io: CommandIO,
  verbose: boolean,
): void {
  const { outcome, local, behind, changes, conflicts, workflows } = result;
  if (outcome === 'planned' || outcome === 'published') {
    reportAlertRetirements(workflows, null, { dryRun: outcome === 'planned' });
  }
  if (local.length > 0) {
    io.log(
      'info',
      outcome === 'planned' && verbose
        ? `${describeLocalFiles(local.length)}:\n${local.map((path) => `  ${path}`).join('\n')}`
        : `${describeLocalFiles(local.length)}.`,
    );
  }
  if (behind.length > 0) {
    io.log(
      'info',
      `Kept the deployment's version of ${behind.length} path(s) it changed since this checkout last fetched or published them.${fetchHint(project)}`,
    );
  }
  if (outcome === 'conflicted') {
    io.log('error', formatConflicts(conflicts));
  }
  if (outcome === 'planned' && result.required_version_bump !== null) {
    const { summary, detail } = result.required_version_bump;
    io.log('warn', `${summary}. ${detail}`);
  }
  for (const change of verbose && (outcome === 'planned' || outcome === 'published')
    ? changes
    : []) {
    io.log('step', `${describeChange(change)} ${change.path}`);
  }
}

/**
 * Returns whether changing project configuration or deployment state can
 * resolve `error`.
 */
function isActionable(error: unknown): error is Error {
  return (
    UnsupportedSchemaVersionError.is(error) ||
    NoFileStoreError.is(error) ||
    FileStoreAuthError.is(error) ||
    ProjectDBUnavailableError.is(error) ||
    DeploymentNotInitializedError.is(error) ||
    FileStoreNotInitializedError.is(error) ||
    CoordinationNotInitializedError.is(error) ||
    StaleDeploymentError.is(error) ||
    MissingResourceGrantsError.is(error) ||
    ResourceDeclarationsError.is(error) ||
    UnsupportedResourcesError.is(error) ||
    ResourceInstallLockedError.is(error) ||
    ResourceObjectConflictError.is(error) ||
    TableAdoptionRequiredError.is(error) ||
    isMissingEnvError(error)
  );
}

/**
 * Converts actionable publication failures to `CommandFailedError`. Adds a
 * resume command when resource installation stops partway through.
 */
function publicationFailure(error: unknown, resume: string): unknown {
  if (RequiredVersionBumpRefusedError.is(error)) {
    return new CommandFailedError(error.message, { cause: error });
  }
  if (isActionable(error)) {
    return new CommandFailedError(`${error.message} Nothing was published.`, { cause: error });
  }
  if (ResourceInstallLockLostError.is(error)) {
    return new CommandFailedError(
      `${error.message} Run \`${resume}\` again to resume installation.`,
      { cause: error },
    );
  }
  // The ledger records completed installation steps, so a later publication can resume.
  const failures = resourceStepFailures(error);
  if (failures !== null) {
    return new CommandFailedError(
      `${failures.map(({ message }) => message).join('\n')}\nRun \`noemata resource status\` to see what was installed, and \`${resume}\` again to resume.`,
      { cause: error },
    );
  }
  return error;
}

/**
 * Restores a missing head to a stored revision and resumes resource
 * installation without publishing draft files or creating a revision.
 */
export async function runRestoreHead(): Promise<void> {
  await runCLICommand(
    async ({ args, logger: diagnosticLogger }) => {
      const verbose = args.values.verbose || args.values.debug || args.values.trace;
      const logger = verbose ? diagnosticLogger : SILENT_LOGGER;
      const project = await resolveProject({
        cwd: process.cwd(),
        interactive: process.stdin.isTTY ?? false,
        projectDir: args.values.project,
      });
      const dryRun = args.values['dry-run'] ?? false;
      const restoreHead = args.values['restore-head'];
      clack.intro(`${dryRun ? 'Publish (dry run)' : 'Publish'}: ${project.name}`);
      if (
        restoreHead === undefined ||
        args.values.message !== undefined ||
        args.values.force ||
        args.values['adopt-tables']
      ) {
        clack.log.error(
          '--restore-head needs a revision ID and cannot be combined with publication or validation options.',
        );
        throw new GracefulExitError(1);
      }
      try {
        if (!project.config.fs) {
          throw new NoFileStoreError('unset');
        }
        const revision = await withInterruptSignal((signal) =>
          restoreDeploymentHead({
            project,
            logger,
            revisionID: restoreHead,
            dryRun,
            verbose,
            signal,
          }),
        );
        clack.outro(
          `${dryRun ? 'Dry run: would restore' : 'Restored'} the head to revision ${revision.id} (generation ${revision.generation}).${dryRun ? ' Nothing was written.' : ''}`,
        );
      } catch (error) {
        const failure =
          DeploymentHeadExistsError.is(error) || FileNotFoundError.is(error)
            ? new CommandFailedError(error.message, { cause: error })
            : publicationFailure(error, `noemata publish --restore-head ${restoreHead}`);
        if (!CommandFailedError.is(failure)) {
          throw failure;
        }
        clack.log.error(failure.message);
        clack.outro('Head recovery failed.');
        throw new GracefulExitError(1);
      }
    },
    {
      usage: 'noemata publish --restore-head <id> [--project <path>] [--dry-run] [--verbose]',
      description: 'Restore a lost head and resume its resource installation.',
      options: {
        project: {
          type: 'string',
          short: 'p',
          description: 'Path to the project directory (defaults to the nearest ancestor).',
        },
        'restore-head': {
          type: 'string',
          description:
            'Restore a missing head to this stored revision and resume its resource installation without publishing draft files or creating a revision. Refuses to replace a different existing head. Supports --dry-run.',
        },
        message: { type: 'string', short: 'm', description: 'Not allowed with --restore-head.' },
        'dry-run': {
          type: 'boolean',
          default: false,
          description: 'Report the restored head and its installation without writing anything.',
        },
        force: { type: 'boolean', default: false, description: 'Not allowed with --restore-head.' },
        'adopt-tables': {
          type: 'boolean',
          default: false,
          description: 'Not allowed with --restore-head.',
        },
        verbose: {
          type: 'boolean',
          default: false,
          description: 'Print diagnostic logs and every resource installation step.',
        },
      },
    },
  );
}
