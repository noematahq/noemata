import * as clack from '@clack/prompts';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import { runCLICommand } from '../run_cli_command.ts';
import { configureProject, resolveTlsFlag } from '../init/configure.ts';
import { assertProjectEnvPrepared } from '../init/env/project_env_prepared.ts';
import { INSTALL_FLAG_OPTIONS, resolveInstallOptions } from '../init/install_options.ts';
import {
  isUnconfigured,
  resolveProjectForSetup,
  type ResolvedProject,
} from '../project/resolve_project.ts';
import { getManagedServices } from '../services/service_kind.ts';
import {
  applyServiceSelection,
  parseServiceNames,
  SERVICE_ALIAS_NAMES,
  type ServiceSelection,
} from '../services/service_selection.ts';
import { InvalidServiceSelectionError } from '../services/service_selection_errors.ts';
import { isProdServerBuildAvailable, PROD_BUILD_HINT } from '../services/noemata/start.ts';
import { resolveDevMode } from '../services/noemata/resolve_launch_mode.ts';
import { SHIFT_PORTS_FLAG_OPTION } from '../services/process/port_shift.ts';
import { editModeEnv } from './edit_mode.ts';
import { EditModeRequiresRemoteError } from './edit_mode_errors.ts';
import { runServices } from './run_services.ts';

const SERVICE_LIST_HINT = `Comma-separated; one or more of: ${SERVICE_ALIAS_NAMES.join(', ')}.`;

/**
 * Resolve the mutually-exclusive `--only` / `--except` flags into a
 * {@link ServiceSelection}. Returns `undefined` when neither is given (start
 * every managed service). Reports a usage error and exits on conflicting flags
 * or an unknown service name.
 */
function resolveServiceSelection(
  only: string | undefined,
  except: string | undefined,
): ServiceSelection | undefined {
  if (only !== undefined && except !== undefined) {
    clack.log.error('Pass at most one of --only / --except.');
    throw new GracefulExitError(1);
  }
  try {
    if (only !== undefined) {
      return { include: parseServiceNames(only) };
    }
    if (except !== undefined) {
      return { exclude: parseServiceNames(except) };
    }
    return undefined;
  } catch (err) {
    if (InvalidServiceSelectionError.is(err)) {
      clack.log.error(err.message);
      throw new GracefulExitError(1);
    }
    throw err;
  }
}

export async function runUp(): Promise<void> {
  await runCLICommand(
    async ({ args, logger, signal }) => {
      const interactive = process.stdin.isTTY ?? false;
      const yes = args.values.yes === true;
      const tls = resolveTlsFlag(args.values.tls, yes);
      // Apply when this run configures the project.
      const install = resolveInstallOptions(args.values);

      const selection = resolveServiceSelection(args.values.only, args.values.except);
      // Also before anything is written — the launch mode follows from the
      // flags and where this CLI runs from, not from the project.
      const prodExplicit = args.values.prod === true;
      const dev = resolveDevMode(args.values.dev === true, prodExplicit);

      const resolved: ResolvedProject = await resolveProjectForSetup({
        projectDir: args.values.project,
        cwd: process.cwd(),
        interactive,
        yes,
      });
      let project: Project = resolved.project;

      // First-time setup: the project was just created with an empty
      // config (no db / collector / app), and `noemata compose up` is the
      // entry point. Configure it inline so the user doesn't have to
      // remember to run `noemata config` first. Non-interactively this
      // requires `--yes` (accept defaults) rather than silently hanging
      // or half-writing a prompt.
      if (isUnconfigured(project) || args.values.config) {
        project = await configureProject(resolved, {
          interactive,
          yes,
          tls,
          // A start is not gated on validating the installed frames.
          checks: 'none',
          ...install,
          logger,
          signal,
          intentToStart: true,
          shiftPorts: args.values['shift-ports'] === true,
        });
      } else {
        await assertProjectEnvPrepared(project);
      }

      // `--edit` overrides the server config for this run through environment
      // variables. Every service that this process starts inherits them,
      // whether it runs attached or under a supervisor.
      if (args.values.edit === true) {
        try {
          Object.assign(process.env, editModeEnv(project.config));
        } catch (error) {
          if (EditModeRequiresRemoteError.is(error)) {
            clack.log.error(error.message);
            throw new GracefulExitError(1);
          }
          throw error;
        }
        clack.log.info(
          'The project directory is the draft of the fs.remote deployment. Workflow scheduling is off for this run.',
        );
      }

      // Explicit `--prod` asserts "run the prebuilt server"; fail fast when
      // this project manages the UI but the bundle isn't built, rather than
      // silently skipping it. Auto-detected prod still degrades to a
      // per-service warning (the build genuinely may be absent in a dev
      // checkout that just never ran `--dev`).
      const selectedServices = applyServiceSelection(getManagedServices(project), selection);
      if (
        prodExplicit &&
        !dev &&
        selectedServices.includes('noemata') &&
        !isProdServerBuildAvailable()
      ) {
        clack.log.error(PROD_BUILD_HINT);
        throw new GracefulExitError(1);
      }

      // Open the UI in the browser once it's ready. Default to on for a human at
      // a terminal and off otherwise (agents, CI, piped invocations), so an
      // unattended `up` never spawns a browser; `--open`/`--no-open` force it.
      const open = (args.values.open as boolean | undefined) ?? interactive;

      await runServices(project, {
        serviceOutput: 'terminal',
        detach: Boolean(args.values.detach),
        dev,
        yes,
        open,
        logger,
        signal,
        selection,
        shiftPorts: args.values['shift-ports'] === true,
        install,
      });
    },
    {
      allowNegative: true,
      usage:
        'noemata compose up [--project <path>] [--only <services> | --except <services>] [--detach] [--dev | --prod] [--edit] [--yes] [--tls <mode>] [--no-skills] [--no-external-edits] [--open | --no-open] [--shift-ports]',
      description:
        'Regenerate service configs and start every managed service (ClickHouse, OTel collector, Noemata UI). External services are skipped. Use --only / --except to start a subset.',
      options: {
        project: {
          type: 'string',
          short: 'p',
          description: 'Path to the project directory (defaults to the nearest ancestor).',
        },
        only: {
          type: 'string',
          description: `Start only the listed services instead of all managed ones. ${SERVICE_LIST_HINT} Mutually exclusive with --except.`,
        },
        except: {
          type: 'string',
          description: `Start all managed services except the listed ones. ${SERVICE_LIST_HINT} Mutually exclusive with --only.`,
        },
        detach: {
          type: 'boolean',
          short: 'd',
          default: false,
          description: 'Spawn a detached supervisor per service instead of running attached.',
        },
        dev: {
          type: 'boolean',
          description:
            'Force development mode: serve the UI from source with hot-reload (Vite HMR + restart-on-change). Monorepo-only. Mutually exclusive with --prod; auto-detected when neither is given.',
        },
        edit: {
          type: 'boolean',
          description:
            'Use the project directory as the draft of the fs.remote deployment for this run, with workflow scheduling off. Does not change noemata.json.',
        },
        prod: {
          type: 'boolean',
          description:
            'Force production mode: start the prebuilt server bundle. Mutually exclusive with --dev; the default when no monorepo is detected.',
        },
        config: {
          type: 'boolean',
          short: 'c',
          default: false,
          description: 'Run configuration wizard',
        },
        yes: {
          type: 'boolean',
          short: 'y',
          default: false,
          description:
            'Accept setup defaults without prompting: local ClickHouse with its default user, files synced to disk, self-signed HTTPS, and detected integrations. Required for non-interactive setup. For `up`, also initialize an unready deployment without asking. Without it, `up` asks in a terminal and stops when no terminal is available.',
        },
        tls: {
          type: 'string',
          description:
            'TLS backend used when this `up` configures the project (requires --yes): `self-signed` (default), `mkcert`, or `none`. See `noemata config --help`.',
        },
        ...INSTALL_FLAG_OPTIONS,
        ...SHIFT_PORTS_FLAG_OPTION,
        open: {
          type: 'boolean',
          description:
            'Open the Noemata UI in your browser once it is ready. Defaults to on in a terminal and off otherwise (agents/CI); use --no-open to disable or --open to force.',
        },
      },
    },
  );
}
