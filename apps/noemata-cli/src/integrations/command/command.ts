import path from 'node:path';
import * as clack from '@clack/prompts';
import { expandHome } from '@noemata/integration-sdk';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import type { RunOptionsConfig } from '@noemata/app-bootstrap/types.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import { runCLICommand } from '../../run_cli_command.ts';
import { INSTALL_FLAG_OPTIONS, resolveInstallOptions } from '../../init/install_options.ts';
import { resolveProject } from '../../project/resolve_project.ts';
import { writeProjectFiles } from '../../project/write_project_files.ts';
import { resolveInstallChecks, VALIDATE_FLAG_OPTIONS } from '../install_checks.ts';
import { installIntegrations } from '../install_integrations.ts';
import { watchIntegrations } from '../watch_integrations.ts';
import { resolveProjectIntegrations } from '../../init/integration_contributions.ts';
import { addIntegration } from './add.ts';
import { checkIntegrationPackage, formatCheckProblems } from './check.ts';
import { formatIntegrationListing, listIntegrations } from './list.ts';
import { removeIntegration } from './remove.ts';

const USAGE =
  'noemata integration <add <package>[@<version>] | <path> | <id>> | remove <package> | <id>> | list | reinstall [<id>...] | watch | check [<dir>]> [--project <path>]';

/** What the installing subcommands install, and how `add`, `remove`, and `reinstall` check the result. */
const INTEGRATION_FLAG_OPTIONS = {
  ...INSTALL_FLAG_OPTIONS,
  ...VALIDATE_FLAG_OPTIONS,
} satisfies RunOptionsConfig;

/**
 * {@link ids} as a set, once every id names an enabled integration.
 *
 * @throws {GracefulExitError} when an id names no enabled integration.
 */
async function enabledIds(project: Project, ids: readonly string[]): Promise<ReadonlySet<string>> {
  const { enabled } = await resolveProjectIntegrations(project);
  const known = new Set(enabled.map((integration) => integration.id));
  const unknown = ids.filter((id) => !known.has(id));
  if (unknown.length > 0) {
    clack.log.error(
      `${unknown.join(', ')} ${unknown.length === 1 ? 'is' : 'are'} not enabled for ${project.name}. Enabled integrations: ${[...known].sort().join(', ')}.`,
    );
    throw new GracefulExitError(1);
  }
  return new Set(ids);
}

export async function runIntegrationCommand(): Promise<void> {
  await runCLICommand(
    async ({ args, logger, signal }) => {
      const [subcommand, spec, ...rest] = args.positionals;
      if (subcommand === 'check') {
        const dir = path.resolve(process.cwd(), expandHome(spec ?? '.'));
        clack.intro(`Check integration package: ${dir}`);
        const report = await checkIntegrationPackage(dir, signal);
        if (report.problems.length > 0) {
          clack.log.error(formatCheckProblems(report.problems));
          clack.outro(`${report.problems.length} problem(s) found.`);
          throw new GracefulExitError(1);
        }
        clack.log.success(
          `${report.packageName}@${report.version} provides ${report.ids.join(', ')}.`,
        );
        clack.outro('No problems found.');
        return;
      }

      const project = await resolveProject({
        cwd: process.cwd(),
        interactive: process.stdin.isTTY ?? false,
        projectDir: args.values.project,
      });

      switch (subcommand) {
        case 'list': {
          clack.intro(`Integrations: ${project.name}`);
          clack.log.message(formatIntegrationListing(await listIntegrations(project)));
          clack.outro('');
          return;
        }
        case 'reinstall': {
          clack.intro(`Reinstall integrations: ${project.name}`);
          const ids = spec === undefined ? [] : [spec, ...rest];
          await installIntegrations(project, {
            ...resolveInstallOptions(args.values),
            only: ids.length === 0 ? null : await enabledIds(project, ids),
            checks: resolveInstallChecks(args.values),
            logger,
            signal,
          });
          clack.outro('Integrations are installed.');
          return;
        }
        case 'watch': {
          clack.intro(`Watch integrations: ${project.name}`);
          const install = resolveInstallOptions(args.values);
          await installIntegrations(project, {
            ...install,
            only: null,
            checks: 'none',
            logger,
            signal,
          });
          await watchIntegrations({ project, install, logger, signal });
          clack.outro('Stopped watching.');
          return;
        }
        case 'add':
        case 'remove': {
          if (!spec) {
            clack.log.error(`Usage: ${USAGE}`);
            throw new GracefulExitError(1);
          }
          clack.intro(`Integrations: ${project.name}`);
          const next =
            subcommand === 'add'
              ? await addIntegration(project, spec)
              : await removeIntegration(project, spec);
          // The collector config depends on the enabled integrations.
          await writeProjectFiles(next);
          await installIntegrations(next, {
            ...resolveInstallOptions(args.values),
            only: null,
            checks: resolveInstallChecks(args.values),
            logger,
            signal,
          });
          clack.outro('Project is up to date with noemata.json.');
          return;
        }
        default:
          clack.log.error(`Usage: ${USAGE}`);
          throw new GracefulExitError(1);
      }
    },
    {
      allowPositionals: true,
      allowNegative: true,
      usage: USAGE,
      description:
        "Manage which integrations a project has. `add` installs a package from npm (or a local checkout, as a link) with the project's package manager and records it under integrations.installed, or records a shipped integration by id; `remove` reverses that; `list` shows every integration with its source and whether it loaded; `reinstall` installs the frame packs, skills, and file edits of the named integrations, or of every enabled one, and validates the frames it wrote; `watch` installs every enabled integration and installs again whenever a frame pack or skill file in an integration's source changes; `check` validates an integration package in a directory the way a project would load it, without a project.",
      options: {
        project: {
          type: 'string',
          short: 'p',
          description: 'Path to the project directory (defaults to the nearest ancestor).',
        },
        ...INTEGRATION_FLAG_OPTIONS,
      },
    },
  );
}
