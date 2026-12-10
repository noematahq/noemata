import * as clack from '@clack/prompts';
import {
  MissingResourceGrantsError,
  ResourceDeclarationsError,
  UnsupportedResourcesError,
  ResourceInstallLockedError,
  ResourceInstallLockLostError,
  ResourceObjectConflictError,
  TableAdoptionRequiredError,
  resourceStepFailures,
} from '@noemata/clickhouse/shared/db/resources/resource_install_errors.ts';
import {
  DeploymentNameMismatchError,
  UnsupportedSchemaVersionError,
} from '@noemata/cwd/deployment/errors';
import { RemoteCoordinationRequiredError } from '@noemata/deployment/client/coordination_errors.ts';
import { FileStoreSchemaNotCurrentError } from '@noemata/deployment/storage/storage_errors.ts';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import type { Logger } from '@noemata/telemetry/logger';
import type { Project } from '@noemata/project-config/project_config.ts';
import { reportPublicationChecks } from '../../publish/report_publication_checks.ts';
import { FileStoreAuthError, NoFileStoreError } from '../db/project_file_store_errors.ts';
import { ProjectDBUnavailableError } from '../db/project_db_errors.ts';
import type { DeploymentDependentService } from '../../services/deployment_gate.ts';
import { isMissingEnvError } from '../../services/service_start.ts';
import { withInterruptSignal } from '../../util/with_interrupt_signal.ts';
import { getCliVersion } from '../../version.ts';
import { resolveFileStoreTarget } from '../db/resolve_file_store_target.ts';
import { worktreeScopedConfig } from '../worktree_scope.ts';
import { AdoptionPolicy } from '../../resource/confirm_adoption.ts';
import {
  checkDeployment,
  type DeploymentCheck,
  type ProjectInitializationStep,
} from './check_deployment.ts';
import { SchemaNewerThanBinaryError } from './deployment_errors.ts';
import { materializeRevision } from './materialize_revision.ts';
import { initializeDeployment, prepareDeployment } from './initialize_deployment.ts';

const INVALID_INITIAL_REVISION_REMEDY =
  'Fix them, then repeat this command to initialize the deployment.';

/**
 * What deployment preparation left behind:
 * - `ready`: the deployment serves a revision, or the project has no
 *   deployment to serve.
 * - `unreachable`: ClickHouse could not be reached. `noemata compose up`
 *   initializes the deployment after ClickHouse is available.
 * - `failed`: the operator has to act first, and the server would refuse to
 *   start.
 */
export type DeploymentInitializationReport = 'ready' | 'unreachable' | 'failed';

/**
 * Initializes the project's deployment and reports the outcome to the
 * terminal, or attaches the instance to an existing revision. Reports failures
 * the operator resolves; other failures propagate.
 */
export async function reportDeploymentInitialization(
  project: Project,
  logger: Logger,
  adoption: AdoptionPolicy,
): Promise<DeploymentInitializationReport> {
  return reportPreparedDeployment(project, logger, initializeDeployment, true, adoption);
}

/**
 * Reports schema and storage preparation for configuration and supervised
 * startup. Refuses generation 0 when it would adopt a table. The error directs
 * operators to `noemata init --adopt-tables`.
 */
export async function reportDeploymentPreparation(
  project: Project,
  logger: Logger,
): Promise<DeploymentInitializationReport> {
  return reportPreparedDeployment(
    project,
    logger,
    prepareDeployment,
    false,
    new AdoptionPolicy(false, null),
  );
}

async function reportPreparedDeployment(
  project: Project,
  logger: Logger,
  prepare: typeof initializeDeployment,
  attach: boolean,
  adoption: AdoptionPolicy,
): Promise<DeploymentInitializationReport> {
  try {
    const outcome = await withInterruptSignal(async (signal) => {
      const outcome = await prepare({
        project,
        logger,
        signal,
        version: getCliVersion(),
        adoption,
        onChecked: (report) =>
          reportPublicationChecks(report, {
            workspace: project.dir,
            remedy: INVALID_INITIAL_REVISION_REMEDY,
            staged: new Set(),
          }),
      });
      if ('initialized' in outcome || (attach && 'current' in outcome)) {
        await materializeRevision({ project, logger, signal });
      }
      return outcome;
    });
    if ('invalid' in outcome) {
      return 'failed';
    }
    if ('initialized' in outcome) {
      const { revision, files } = outcome.initialized;
      clack.log.success(
        `Initialized the deployment: revision ${revision.id} (generation 0) holds ${files} file(s).`,
      );
      return 'ready';
    }
    if ('lost' in outcome) {
      const { revision, stored } = outcome.lost;
      clack.log.error(
        `The deployment has no head, but its store holds ${stored} revision(s). ` +
          `The latest is ${revision.id} (generation ${revision.generation}, ${revision.author.name} at ${revision.timestamp}: "${revision.message}"). ` +
          `Run \`noemata publish --restore-head ${revision.id}\` to install its resources and serve it.`,
      );
      return 'failed';
    }
    const { revision } = outcome.current;
    clack.log.info(
      attach
        ? `Attached this instance to revision ${revision.id} (generation ${revision.generation}). No revision was published.`
        : `The deployment serves revision ${revision.id} (generation ${revision.generation}).`,
    );
    return 'ready';
  } catch (error) {
    return reportDeploymentError(error);
  }
}

/**
 * Reports a failure of reading or initializing the deployment that the
 * operator resolves, with the command to run. Any other error is thrown.
 */
function reportDeploymentError(error: unknown): DeploymentInitializationReport {
  if (NoFileStoreError.is(error)) {
    // A project without `fs` has no deployment to initialize.
    clack.log.info(error.message);
    return 'ready';
  }
  if (ProjectDBUnavailableError.is(error)) {
    clack.log.warn(
      `${error.message}\n\`noemata compose up\` initializes the deployment once ClickHouse is reachable.`,
    );
    return 'unreachable';
  }
  if (FileStoreAuthError.is(error) || isMissingEnvError(error)) {
    clack.log.error(
      `${error.message}\nDeployment setup needs the current user's ClickHouse credentials; set them and repeat this command.`,
    );
    return 'failed';
  }
  if (
    MissingResourceGrantsError.is(error) ||
    ResourceDeclarationsError.is(error) ||
    UnsupportedResourcesError.is(error) ||
    ResourceInstallLockedError.is(error) ||
    ResourceInstallLockLostError.is(error) ||
    ResourceObjectConflictError.is(error) ||
    TableAdoptionRequiredError.is(error)
  ) {
    clack.log.error(error.message);
    return 'failed';
  }
  const failures = resourceStepFailures(error);
  if (failures !== null) {
    for (const failure of failures) {
      clack.log.error(failure.message);
    }
    clack.log.info(
      'If generation 0 has not been served, run `noemata init` again and follow any recovery instructions. For a served revision, run `noemata publish` again or `noemata resource reinstall` to resume installation.',
    );
    return 'failed';
  }
  if (
    SchemaNewerThanBinaryError.is(error) ||
    FileStoreSchemaNotCurrentError.is(error) ||
    RemoteCoordinationRequiredError.is(error) ||
    DeploymentNameMismatchError.is(error) ||
    UnsupportedSchemaVersionError.is(error)
  ) {
    clack.log.error(error.message);
    return 'failed';
  }
  throw error;
}

/**
 * Whether `noemata compose up` may initialize a deployment that is not ready: `yes`
 * with `--yes`, `ask` in a terminal, and `no` otherwise.
 */
export type DeploymentInitializationConsent = 'yes' | 'ask' | 'no';

/**
 * Checks deployment readiness without writing. If initialization is needed,
 * `consent` decides whether to initialize, ask for confirmation, or report the
 * required steps without initializing.
 */
export async function reportDeploymentReadiness(
  project: Project,
  logger: Logger,
  options: { consent: DeploymentInitializationConsent },
): Promise<DeploymentInitializationReport> {
  let check: DeploymentCheck;
  try {
    check = await withInterruptSignal((signal) => checkDeployment({ project, logger, signal }));
  } catch (error) {
    return reportDeploymentError(error);
  }
  if ('ready' in check) {
    const { revision } = check.ready;
    clack.log.info(
      `The deployment serves revision ${revision.id} (generation ${revision.generation}).`,
    );
    return 'ready';
  }
  const pending =
    `The deployment ${describeDeploymentLocation(project)} is not ready to serve. Preparing it would:\n` +
    check.pending.steps.map((step) => `- ${describeInitializationStep(step)}`).join('\n');
  if (options.consent === 'no') {
    clack.log.error(
      `${pending}\nRun \`noemata compose up --yes\` to prepare deployment storage and initialize generation 0 when needed.`,
    );
    return 'failed';
  }
  if (options.consent === 'ask') {
    clack.log.warn(pending);
    const confirmed = await clack.confirm({
      message: 'Prepare the deployment?',
      // A local file store belongs to this checkout; a remote one can be shared.
      initialValue: !isRemoteFileStore(project),
    });
    if (clack.isCancel(confirmed) || !confirmed) {
      clack.log.error('Deployment preparation was declined.');
      return 'failed';
    }
  }
  return reportDeploymentPreparation(project, logger);
}

/** Returns whether the project stores deployment files in ClickHouse (`fs.remote`). */
function isRemoteFileStore(project: Project): boolean {
  const { fs } = worktreeScopedConfig(project);
  return fs !== undefined && 'remote' in fs;
}

/** Returns the deployment location for a status message. */
function describeDeploymentLocation(project: Project): string {
  if (!isRemoteFileStore(project)) {
    return `in ${project.dir}`;
  }
  const config = worktreeScopedConfig(project);
  const { clickhouse, deployment } = resolveFileStoreTarget(config, project.worktreeName);
  return `in the database "${deployment}" at ${clickhouse.hosts}`;
}

function describeInitializationStep(step: ProjectInitializationStep): string {
  if ('sessions_table' in step) {
    return 'create the sessions table';
  }
  if ('coordination' in step) {
    return 'create the coordination table';
  }
  if ('revision' in step) {
    return "publish the first revision (generation 0) from the deployment's files";
  }
  return 'missing' in step.schema
    ? "create the file store's tables"
    : `apply this version's file-store schema; the current schema is ${step.schema.stale.applied.version}/${step.schema.stale.applied.fingerprint}`;
}

/** The error for each service that cannot start while the deployment is unready. */
const WAITING_FOR_DEPLOYMENT: Record<DeploymentDependentService, string> = {
  noemata: 'The server cannot start until the deployment is ready.',
  collector:
    'The collector cannot start until the deployment is ready. ' +
    "The deployment owns the collector's tables (`collect.schema`), and the first publication creates them.",
};

/**
 * Exits with code 1 when the deployment is unready.
 *
 * @param waiting The service that cannot start until the deployment is ready.
 * @param command The command to run again after resolving the readiness problem.
 */
export function assertDeploymentReady(
  report: DeploymentInitializationReport,
  waiting: DeploymentDependentService,
  command: string,
): void {
  if (report !== 'ready') {
    clack.log.error(
      `${WAITING_FOR_DEPLOYMENT[waiting]} Resolve the problem above, then run \`${command}\` again.`,
    );
    throw new GracefulExitError(1);
  }
}
