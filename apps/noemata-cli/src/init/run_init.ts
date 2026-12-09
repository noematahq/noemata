import { existsSync } from 'node:fs';
import path from 'node:path';
import * as clack from '@clack/prompts';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import type { Logger } from '@noemata/telemetry/logger';
import type { Project } from '@noemata/project-config/project_config.ts';
import { runCLICommand } from '../run_cli_command.ts';
import {
  reportDeploymentInitialization,
  reportDeploymentPreparation,
  type DeploymentInitializationReport,
} from '../project/deployment/report_initialization.ts';
import { isManagedClickHouse } from '../project/db/derive_clickhouse_db.ts';
import { AdoptionPolicy, confirmAdoption } from '../resource/confirm_adoption.ts';
import { NOEMATA_PROJECT_CONFIG } from '../project/project_files.ts';
import { isUnconfigured, resolveProjectForSetup } from '../project/resolve_project.ts';
import { resolveInstallChecks, VALIDATE_FLAG_OPTIONS } from '../integrations/install_checks.ts';
import { listRunningServices } from '../services/process/running.ts';
import {
  assertConfigurable,
  completeProject,
  configureProject,
  resolveTlsFlag,
  type ConfigureProjectOptions,
} from './configure.ts';
import {
  INSTALL_FLAG_OPTIONS,
  resolveExternalEdits,
  resolveInstallOptions,
} from './install_options.ts';
import { installTrayOnInit } from './install_tray_on_init.ts';
import { registerProject } from './register_project.ts';

interface ConfigFlowValues {
  project?: string;
  yes?: boolean;
  tls?: string;
  integrations?: boolean;
  skills?: boolean;
  'external-edits'?: boolean;
  register?: boolean;
  validate?: boolean;
}

interface InitFlowValues extends ConfigFlowValues {
  'adopt-tables'?: boolean;
}

function configureOptions(
  values: ConfigFlowValues,
  logger: Logger,
  signal: AbortSignal,
): ConfigureProjectOptions {
  const yes = values.yes === true;
  return {
    interactive: process.stdin.isTTY ?? false,
    yes,
    tls: resolveTlsFlag(values.tls, yes),
    checks: resolveInstallChecks(values),
    ...resolveInstallOptions(values),
    // `init` and `config` start no services.
    shiftPorts: false,
    logger,
    signal,
  };
}

/**
 * Initializes the deployment, which the CLI owns. The server publishes no
 * revision and applies no schema. When no services are running, prints the
 * `noemata compose up` command. Leaves a managed ClickHouse deployment for
 * `compose up` when ClickHouse is not running. Reports unreachable external
 * ClickHouse and exits non-zero only when the operator must act first.
 *
 * @param prepare Initializes or prepares the deployment and reports the outcome.
 */
async function prepareOrExit(
  project: Project,
  prepare: () => Promise<DeploymentInitializationReport>,
): Promise<void> {
  const running = new Set((await listRunningServices(project)).map((service) => service.name));
  // Skip the connection when managed ClickHouse is stopped; another process
  // may be listening on its configured port.
  const pending =
    project.config.db !== undefined &&
    isManagedClickHouse(project.config.db) &&
    !running.has('clickhouse');
  if (!pending) {
    if ((await prepare()) === 'failed') {
      throw new GracefulExitError(1);
    }
  }
  if (running.size === 0) {
    clack.outro(
      pending
        ? 'Run `noemata compose up` to start the services and initialize the deployment.'
        : 'Run `noemata compose up` to start the services.',
    );
  }
}

/**
 * Register the project unless the CLI option or project setting disables it.
 * Install the macOS menu bar app when requested and external edits are enabled.
 */
async function applyEditsOutsideRepository(
  project: Project,
  options: ConfigureProjectOptions,
  { register, installTray }: { register: boolean | undefined; installTray: boolean },
): Promise<void> {
  if (register ?? project.config.register ?? true) {
    await registerProject(project);
  }
  if (!installTray) {
    return;
  }
  if (resolveExternalEdits(options.externalEdits, project.config.integrations?.external_edits)) {
    await installTrayOnInit();
  } else if (process.platform === 'darwin') {
    clack.log.info(
      'Skipped installing the Noemata menu bar item because external edits are off. Run `noemata tray install` to install it.',
    );
  }
}

/**
 * `noemata config`: run the wizard on the nearest project (or propose one),
 * then prepare its deployment storage.
 */
async function runConfigFlow(
  values: ConfigFlowValues,
  logger: Logger,
  signal: AbortSignal,
): Promise<void> {
  const options = configureOptions(values, logger, signal);
  // Check the precondition before the first prompt, so a run that can neither
  // prompt nor accept defaults fails clean instead of asking where the
  // project should live and then refusing to configure it.
  assertConfigurable(options.interactive, options.yes);
  const resolved = await resolveProjectForSetup({
    cwd: process.cwd(),
    interactive: options.interactive,
    projectDir: values.project,
    yes: options.yes,
  });
  const project = await configureProject(resolved, options);
  await applyEditsOutsideRepository(project, options, {
    register: values.register,
    installTray: false,
  });
  await prepareOrExit(project, () => reportDeploymentPreparation(project, logger));
}

/**
 * `noemata init`: bring the project at the target directory and its
 * deployment to generation 0, or attach the instance to an existing deployment. A new project
 * runs the wizard; an existing one keeps its settings and is asked only about
 * what is unset. Attaching an instance publishes no changes.
 */
async function runInitFlow(
  values: InitFlowValues,
  logger: Logger,
  signal: AbortSignal,
): Promise<void> {
  const options = configureOptions(values, logger, signal);
  const target = path.resolve(values.project ?? process.cwd());
  // A project already at the target needs no terminal when nothing is unset.
  if (!existsSync(path.join(target, NOEMATA_PROJECT_CONFIG))) {
    assertConfigurable(options.interactive, options.yes);
  }
  const resolved = await resolveProjectForSetup({
    cwd: process.cwd(),
    interactive: options.interactive,
    projectDir: values.project,
    init: true,
    yes: options.yes,
  });
  const project =
    resolved.create === null && !isUnconfigured(resolved.project)
      ? await completeProject(resolved, options)
      : await configureProject(resolved, options);
  await applyEditsOutsideRepository(project, options, {
    register: values.register,
    installTray: true,
  });
  // A terminal run without `--yes` asks before generation 0 adopts a table.
  const adoption = new AdoptionPolicy(
    values['adopt-tables'] ?? false,
    options.interactive && !options.yes ? confirmAdoption : null,
  );
  await prepareOrExit(project, () => reportDeploymentInitialization(project, logger, adoption));
}

export async function runConfig(): Promise<void> {
  await runCLICommand(
    async ({ args, logger, signal }) => {
      await runConfigFlow(args.values, logger, signal);
    },
    {
      allowNegative: true,
      usage:
        'noemata config [--project <path>] [--yes] [--tls <mode>] [--no-validate] [--no-skills] [--no-external-edits] [--no-register]',
      description:
        'Run the interactive setup wizard. Prompts for database, collector, integrations, and writes the project + managed service configs.',
      options: {
        project: {
          type: 'string',
          short: 'p',
          description: 'Path to the project directory (defaults to the nearest ancestor).',
        },
        yes: {
          type: 'boolean',
          short: 'y',
          default: false,
          description:
            'Accept non-interactive defaults without prompting (local ClickHouse with its default user, files synced to disk, self-signed HTTPS, all detected integrations). Required to configure non-interactively; runs no prompts even in a terminal.',
        },
        tls: {
          type: 'string',
          description:
            'TLS backend for the non-interactive path (requires --yes): `self-signed` (default; encrypted HTTPS/HTTP-2, browser warning), `mkcert` (browser-trusted, but trusting the CA needs a terminal `mkcert -install`), or `none` (plain HTTP). Overrides a project’s recorded TLS choice, so it doubles as the self-signed→mkcert upgrade.',
        },
        register: {
          type: 'boolean',
          description:
            'Add the project to `~/.noemata/registry.json`, which the menu bar app lists. Use --no-register to leave it out. Defaults to the project’s `register` setting (true when unset); this flag overrides the setting for this run.',
        },
        ...INSTALL_FLAG_OPTIONS,
        ...VALIDATE_FLAG_OPTIONS,
      },
    },
  );
}

export async function runInit(): Promise<void> {
  await runCLICommand(
    async ({ args, logger, signal }) => {
      await runInitFlow(args.values, logger, signal);
    },
    {
      allowNegative: true,
      usage:
        'noemata init [--project <path>] [--yes] [--tls <mode>] [--adopt-tables] [--no-validate] [--no-skills] [--no-external-edits] [--no-register]',
      description:
        'Bring the project at the target directory and its deployment to a ready state: create the project with the setup wizard, or keep an existing one and ask only about unset settings, then create generation 0 for a new deployment or attach this instance to the existing revision. Attachment publishes no changes; use publish for installation retries.',
      options: {
        project: {
          type: 'string',
          short: 'p',
          description:
            'The project directory (defaults to the current directory). A project there is adopted; otherwise it pre-fills the location prompt.',
        },
        yes: {
          type: 'boolean',
          short: 'y',
          default: false,
          description:
            'Accept non-interactive defaults without prompting (local ClickHouse with its default user, files synced to disk, self-signed HTTPS, all detected integrations). Fills only unset settings of an existing project. Required to create a project non-interactively; runs no prompts even in a terminal.',
        },
        tls: {
          type: 'string',
          description:
            'TLS backend for the non-interactive path (requires --yes): `self-signed` (default; encrypted HTTPS/HTTP-2, browser warning), `mkcert` (browser-trusted, but trusting the CA needs a terminal `mkcert -install`), or `none` (plain HTTP).',
        },
        'adopt-tables': {
          type: 'boolean',
          description:
            'Approve adoption of every existing table without an owner comment that a `managed: true` table entry declares. Without it, a terminal run asks after showing the plan, and a run with --yes or without a terminal refuses.',
        },
        register: {
          type: 'boolean',
          description:
            'Add the project to `~/.noemata/registry.json`, which the menu bar app lists. Use --no-register to leave it out. Defaults to the project’s `register` setting (true when unset); this flag overrides the setting for this run.',
        },
        ...INSTALL_FLAG_OPTIONS,
        ...VALIDATE_FLAG_OPTIONS,
      },
    },
  );
}
