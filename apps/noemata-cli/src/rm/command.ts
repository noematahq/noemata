import fsp from 'node:fs/promises';
import path from 'node:path';
import * as clack from '@clack/prompts';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import { TrackedPaths } from '@noemata/cwd/host/tracked_paths';
import { runCLICommand } from '../run_cli_command.ts';
import { removeSkills } from '../init/install_skills.ts';
import { getProjectsConfig, unlinkProjectFromRegistry } from '../project/project_files.ts';
import { getProjectPaths, type ProjectPaths } from '../project/project_paths.ts';
import { resolveProject } from '../project/resolve_project.ts';
import { readStatus } from '../services/process/pid_helpers.ts';
import { stopAllForProject } from '../services/process/running.ts';
import { SERVICE_KINDS, pidFile } from '../services/service_kind.ts';
import { answerOrExit } from '../util/answer_or_exit.ts';
import { unregisterProject } from './unregister_project.ts';

export async function runRm(): Promise<void> {
  await runCLICommand(
    async ({ args }) => {
      const force = Boolean(args.values.force);
      const interactive = process.stdin.isTTY ?? false;

      // `rm` is destructive and confirms before acting. Without a TTY there's
      // no way to confirm, so fail cleanly rather than half-prompting — pass
      // `--force` to delete unattended.
      if (!force && !interactive) {
        clack.log.error(
          '`noemata rm` needs confirmation. Re-run with --force to unlink and delete ' +
            "Noemata's files without prompting.",
        );
        throw new GracefulExitError(1);
      }

      // `rm` finds the project to remove or fails — it never prompts to pick or
      // create one (you'd never `rm` a project you'd have to create first). So
      // resolve non-interactively regardless of `--force`/TTY: a missing project
      // (or a `--project` that doesn't exist) fails cleanly with "no project
      // found". The TTY still gates the deletion confirmation below.
      const project = await resolveProject({
        cwd: process.cwd(),
        interactive: false,
        projectDir: args.values.project,
      });
      const paths = getProjectPaths(project);

      const statuses = await Promise.all(
        SERVICE_KINDS.map(async (service) => ({
          service,
          running: (await readStatus(pidFile(paths, service))).running,
        })),
      );
      const runningServices = statuses.filter((s) => s.running).map((s) => s.service);

      if (runningServices.length > 0) {
        if (!force) {
          clack.log.error(
            `Cannot remove project — services running: ${runningServices.join(', ')}.\n  Stop them first with \`noemata compose stop\`, or re-run with --force.`,
          );
          throw new GracefulExitError(1);
        }
        clack.log.info(`Stopping ${runningServices.join(', ')}…`);
        await stopAllForProject(project);
      }

      const dirLabel = path.relative(process.cwd(), project.dir) || '.';

      if (!force) {
        const ok = answerOrExit(
          await clack.confirm({
            message: `Remove ${dirLabel} from the project registry?`,
            initialValue: false,
          }),
        );
        if (!ok) {
          clack.cancel('Cancelled.');
          throw new GracefulExitError(0);
        }
      }

      // Additionally offer to delete the files Noemata owns in the project dir
      // (config, state, secrets, and any on-disk workspace content it
      // materialized). Defaults to yes; `--force` takes the default unprompted.
      const deleteFiles =
        force ||
        answerOrExit(
          await clack.confirm({
            message: `Also delete Noemata's files in ${dirLabel}? (config, state, .env, and on-disk workspace content)`,
            initialValue: true,
          }),
        );

      // Skills are installed at the shared host/repo root and used by every
      // project under it, so only sweep them when this is the last project.
      const projectsConfig = await getProjectsConfig(project.dir);
      const isOnlyProject =
        !projectsConfig || projectsConfig.projects.every((p) => p.dir === project.dir);

      const manifestFile = await unlinkProjectFromRegistry(project.dir, project.dir);
      if (manifestFile) {
        clack.log.success(`Removed ${project.dir} from ${manifestFile}.`);
      } else {
        clack.log.info(
          `${project.dir} was not listed in any \`noemata.projects.json\` — nothing to unlink.`,
        );
      }

      await unregisterProject(project);

      if (deleteFiles) {
        await deleteNoemataFiles(paths, { removeSkills: isOnlyProject });
        clack.log.success(`Deleted Noemata's files in ${project.dir}.`);
        if (!isOnlyProject) {
          clack.log.info('Kept installed skills — other projects still use them.');
        }
      } else {
        const targets = [
          paths.projectFile,
          paths.versionsLock,
          paths.configDir,
          paths.stateDir,
          paths.envFile,
        ];
        clack.log.info(`To delete files later:\n  rm -rf ${targets.map(quote).join(' ')}`);
      }
    },
    {
      usage: 'noemata rm [--project <path>] [--force]',
      description:
        'Unlink the project from `noemata.projects.json` and `~/.noemata/registry.json` and, when confirmed, delete the files Noemata owns in the project directory. Refuses to run while services are alive unless --force is set.',
      options: {
        project: {
          type: 'string',
          short: 'p',
          description: 'Path to the project directory (defaults to the nearest ancestor).',
        },
        force: {
          type: 'boolean',
          short: 'f',
          default: false,
          description:
            'Stop running services and skip the confirm prompts, taking their defaults (unlink, and delete Noemata files).',
        },
      },
    },
  );
}

/**
 * Deletes every file that Noemata manages in the project directory: the
 * generated config, state, and secrets, the version lock, the installed frame
 * packs, and the workspace content written to disk (`@frames/`,
 * `settings.json`, and every path in `.data/tracked.json`). The directory
 * itself and unrelated files that the user added are kept. The removals run
 * in parallel with `recursive` and `force`, so deleting a parent before or
 * together with a child it contains does not fail with ENOENT.
 *
 * {@link removeSkills} deletes the agent skills that Noemata installed at the
 * shared host or repo root. The caller sets `options.removeSkills` only when
 * it removes the last project, because every project under that root uses
 * those skills.
 */
export async function deleteNoemataFiles(
  paths: ProjectPaths,
  options: { removeSkills: boolean },
): Promise<void> {
  const root = paths.root;

  // `tracked` is empty when there is no `.data/tracked.json`, which is the case
  // for a checkout that never fetched or published.
  const tracked = (await new TrackedPaths(root).read()).paths;

  const owned = new Set<string>([
    paths.projectFile,
    paths.versionsLock,
    paths.envFile,
    paths.configDir,
    paths.stateDir,
    path.join(root, '@frames'),
    path.join(root, 'settings.json'),
    ...[...tracked.keys()].map((rel) => path.join(root, rel)),
  ]);

  await Promise.all([...owned].map((target) => fsp.rm(target, { recursive: true, force: true })));

  // The `noemata-`-prefixed agent skills Noemata installs (under
  // `.claude/skills/`, `.agents/skills/`, …) live outside the project tree at a
  // shared root, so remove them — through the installer's own teardown — only
  // when this was the last project using them.
  if (options.removeSkills) {
    await removeSkills(root);
  }
}

function quote(s: string): string {
  return `'${s.replace(/'/g, "'\\''")}'`;
}
