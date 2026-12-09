import * as clack from '@clack/prompts';
import {
  planStoredRevisionResources,
  reinstallResources,
} from '@noemata/clickhouse/shared/db/resources/publication_resources.ts';
import {
  MissingResourceGrantsError,
  ResourceDeclarationsError,
  UnsupportedResourcesError,
  ResourceInstallLockedError,
  ResourceInstallLockLostError,
  resourceStepFailures,
  TableAdoptionRequiredError,
} from '@noemata/clickhouse/shared/db/resources/resource_install_errors.ts';
import type { ClickHouseResourceInstaller } from '@noemata/clickhouse/shared/db/resources/resource_installer.ts';
import {
  isEmptyPrune,
  pruneResources,
} from '@noemata/clickhouse/shared/db/resources/prune_resources.ts';
import { DeploymentNotInitializedError } from '@noemata/cwd/deployment/errors';
import type { DeploymentHistory } from '@noemata/cwd/deployment/history';
import { FileStoreNotInitializedError } from '@noemata/cwd/file_store';
import { CoordinationNotInitializedError } from '@noemata/std/coordination/coordination_errors.ts';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import {
  coordinatorInstallLock,
  type ResourceInstallLock,
} from '@noemata/clickhouse/shared/db/resources/resource_install_lock.ts';
import { NO_ADOPTIONS } from '@noemata/clickhouse/shared/db/resources/resource_installer.ts';
import type { CredentialClient } from '@noemata/secrets/shared/credential_client.ts';
import { runCLICommand } from '../run_cli_command.ts';
import { ProjectDBUnavailableError } from '../project/db/project_db_errors.ts';
import { FileStoreAuthError, NoFileStoreError } from '../project/db/project_file_store_errors.ts';
import { withProjectDB } from '../project/db/project_db.ts';
import { withProjectDeployment } from '../project/deployment/with_project_deployment.ts';
import { resolveProject } from '../project/resolve_project.ts';
import { isMissingEnvError } from '../services/service_start.ts';
import { withInterruptSignal } from '../util/with_interrupt_signal.ts';
import { projectCredentialClient } from '../secret/read_credential_statuses.ts';
import {
  hasSteps,
  reportLedgers,
  resourceReport,
  type ResourceReport,
} from './report_resources.ts';
import { installationHolder, withProjectResources } from './with_project_resources.ts';

const USAGE =
  'noemata resource <list | plan [--revision <id>] | reinstall [--dry-run] | prune [--dry-run] | status> [--verbose] [--project <path>]';

const SUBCOMMANDS = ['plan', 'reinstall', 'prune', 'status'] as const;

type Subcommand = (typeof SUBCOMMANDS)[number];

function isSubcommand(value: string | undefined): value is Subcommand {
  return SUBCOMMANDS.some((subcommand) => subcommand === value);
}

/**
 * `noemata resource` manages the database resources the deployment's
 * revisions declare in `*.resources.json` files, as the current user:
 *
 * - `plan` prints the steps that converge the database to the head revision,
 *   or to `--revision <id>`, per physical table. `noemata publish` runs
 *   them.
 * - `reinstall` resumes installation or repairs the served revision without publishing files.
 * - `prune` retires the rollups no head declaration names, then drops the
 *   retired rollups whose retention window has passed and the `__nm_*`
 *   columns, indexes and projections no declaration names.
 * - `status` prints the resource ledger.
 *
 * `--dry-run` makes `reinstall` and `prune` print their plans without changing
 * resources. The commands also check the grants their plans require.
 */
export async function runResourceCommand(): Promise<void> {
  await runCLICommand(
    async ({ args, logger }) => {
      const [subcommand, ...rest] = args.positionals;
      if (!isSubcommand(subcommand) || rest.length > 0) {
        clack.log.error(`Usage: ${USAGE}`);
        throw new GracefulExitError(1);
      }
      const revision = args.values.revision ?? null;
      if (revision !== null && subcommand !== 'plan') {
        clack.log.error('--revision applies to `noemata resource plan` only.');
        throw new GracefulExitError(1);
      }
      const dryRun = args.values['dry-run'] ?? false;
      const project = await resolveProject({
        cwd: process.cwd(),
        interactive: process.stdin.isTTY ?? false,
        projectDir: args.values.project,
      });
      clack.intro(`Resources (${subcommand}): ${project.name}`);
      const report = resourceReport({ detail: args.values.verbose === true ? 'steps' : 'objects' });
      try {
        await withInterruptSignal((signal) =>
          withProjectDB({ project, logger }, (db) =>
            withProjectDeployment(
              { db, reads: 'serving', signal },
              ({ history, coordinator, username, areaLayers }) =>
                withProjectResources(
                  { db, areaLayers, onProgress: report.progress, signal },
                  (installer) => {
                    const lock = coordinatorInstallLock({
                      coordinator,
                      deployment: installer.deployment,
                      holder: installationHolder(username),
                    });
                    return runSubcommand(subcommand, {
                      installer,
                      lock,
                      history,
                      revision,
                      credentials: projectCredentialClient(db),
                      dryRun,
                      report,
                      signal,
                    });
                  },
                ),
            ),
          ),
        );
      } catch (error) {
        if (
          NoFileStoreError.is(error) ||
          FileStoreAuthError.is(error) ||
          ProjectDBUnavailableError.is(error) ||
          DeploymentNotInitializedError.is(error) ||
          FileStoreNotInitializedError.is(error) ||
          CoordinationNotInitializedError.is(error) ||
          MissingResourceGrantsError.is(error) ||
          ResourceDeclarationsError.is(error) ||
          UnsupportedResourcesError.is(error) ||
          ResourceInstallLockedError.is(error) ||
          ResourceInstallLockLostError.is(error) ||
          TableAdoptionRequiredError.is(error) ||
          isMissingEnvError(error)
        ) {
          clack.log.error(error.message);
          clack.outro('Nothing was changed.');
          throw new GracefulExitError(1);
        }
        const failures = resourceStepFailures(error);
        if (failures !== null) {
          for (const failure of failures) {
            clack.log.error(failure.message);
          }
          clack.outro(`Run \`noemata resource ${subcommand}\` again to resume.`);
          throw new GracefulExitError(1);
        }
        throw error;
      }
    },
    {
      allowPositionals: true,
      usage: USAGE,
      description:
        "Plan, reinstall, and prune the database resources declared in the deployment's *.resources.json files, or show the rollup ledger.",
      options: {
        project: {
          type: 'string',
          short: 'p',
          description: 'Path to the project directory (defaults to the nearest ancestor).',
        },
        revision: {
          type: 'string',
          description: 'For `plan`: the revision to plan instead of the head.',
        },
        'dry-run': {
          type: 'boolean',
          default: false,
          description:
            'For `reinstall` and `prune`: print the changes without changing the database.',
        },
        verbose: {
          type: 'boolean',
          default: false,
          description:
            'Print every installation step and its progress with physical object names, instead of one line per declaration.',
        },
      },
    },
  );
}

interface SubcommandOptions {
  installer: ClickHouseResourceInstaller;
  /** Held while a resource command changes the database. */
  lock: ResourceInstallLock;
  history: DeploymentHistory;
  /** The revision `plan` plans, or `null` for the head. */
  revision: string | null;
  credentials: CredentialClient;
  dryRun: boolean;
  report: ResourceReport;
  signal: AbortSignal;
}

async function runSubcommand(subcommand: Subcommand, options: SubcommandOptions): Promise<void> {
  const { installer, history, credentials, report, signal } = options;
  if (subcommand === 'reinstall') {
    await reinstallResources(
      { installer, lock: options.lock, onPlan: report.plan, credentials, adoption: NO_ADOPTIONS },
      history,
      signal,
      options.dryRun ? 'plan' : 'install',
    );
    clack.outro(
      options.dryRun
        ? 'Dry run: nothing was changed.'
        : 'Reinstalled the served revision’s resources.',
    );
    return;
  }
  if (subcommand === 'prune') {
    await pruneCommand(options);
    return;
  }
  const id = options.revision ?? (await history.headID(signal));
  if (id === null) {
    throw new DeploymentNotInitializedError();
  }
  const plan = await planStoredRevisionResources(installer, history, id, credentials, signal);
  switch (subcommand) {
    case 'plan': {
      const retiring = await installer.retiring(plan, signal);
      report.plan(plan, retiring);
      installer.assertInstallable(plan, NO_ADOPTIONS);
      clack.outro(
        hasSteps(plan.tables) || retiring.length > 0
          ? `Planned for revision ${id}.`
          : `The database has every resource revision ${id} declares.`,
      );
      return;
    }
    case 'status': {
      reportLedgers(await installer.ledgers(plan, signal));
      clack.outro(`Read the ledgers of the databases revision ${id} declares resources in.`);
      return;
    }
  }
}

/** Retires undeclared resources and drops expired ones, reporting the plan before execution. */
async function pruneCommand(options: SubcommandOptions): Promise<void> {
  const { report } = options;
  const plan = await pruneResources({
    installer: options.installer,
    lock: options.lock,
    history: options.history,
    credentials: options.credentials,
    dryRun: options.dryRun,
    onPlan: ({ head, retiring, drops }) => {
      report.plan({ ...head, tables: [], refusals: [], notices: [], releases: [] }, retiring);
      report.prune(drops);
    },
    signal: options.signal,
  });
  clack.outro(
    isEmptyPrune(plan)
      ? 'Nothing to prune.'
      : options.dryRun
        ? 'Dry run: nothing was dropped.'
        : 'Pruned.',
  );
}
