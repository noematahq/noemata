import os from 'node:os';
import path from 'node:path';
import * as clack from '@clack/prompts';
import { runCLICommand } from '../run_cli_command.ts';
import { collectProjects, type ProjectListing } from '../project/collect_projects.ts';
import { getProject } from '../project/project_files.ts';
import { USER_REGISTRY_FILE, type StaleRegistryEntry } from '../project/user_registry.ts';
import { registeredProjectsOrExit } from '../project/registered_projects_or_exit.ts';
import { isOutsideRoot } from '../project/is_outside_root.ts';
import { isUnconfigured } from '../project/resolve_project.ts';
import { listRunningServices } from '../services/process/running.ts';

export async function runLs(): Promise<void> {
  await runCLICommand(
    async ({ args }) => {
      const cwd = process.cwd();
      const { projects, stale } = args.values.all
        ? await listRegisteredProjects(cwd)
        : await listNearbyProjects(cwd);

      if (projects.length === 0 && stale.length === 0) {
        clack.log.info(
          args.values.all
            ? `No projects registered in ${USER_REGISTRY_FILE}. Run \`noemata init\` to create one.`
            : 'No Noemata projects found. Run `noemata init` to create one.',
        );
        return;
      }

      clack.intro('Noemata projects');

      const lines = await Promise.all(projects.map((listing) => formatListing(listing, cwd)));
      for (const line of lines) {
        clack.log.message(line);
      }

      for (const { file, problem } of stale) {
        clack.log.warn(`${displayPath(cwd, file)} — ${problem}`);
      }

      clack.outro(`${projects.length} project(s)${stale.length ? `, ${stale.length} stale` : ''}`);
    },
    {
      usage: 'noemata ls [--all]',
      description:
        'List every Noemata project registered in the nearest `noemata.projects.json`, plus the project containing the current directory.',
      options: {
        all: {
          type: 'boolean',
          short: 'a',
          default: false,
          description: 'List every project registered in `~/.noemata/registry.json` instead.',
        },
      },
    },
  );
}

interface Listing {
  projects: ProjectListing[];
  stale: StaleRegistryEntry[];
}

/** The projects in the user registry, marking the one containing {@link cwd}. */
async function listRegisteredProjects(cwd: string): Promise<Listing> {
  const [registered, current] = await Promise.all([registeredProjectsOrExit(), getProject(cwd)]);
  return {
    projects: registered.projects.map((project) => ({
      project,
      isCurrent: current?.dir === project.dir,
    })),
    stale: registered.stale,
  };
}

/** The manifest and current-directory projects, with stale manifest entries in registry form. */
async function listNearbyProjects(cwd: string): Promise<Listing> {
  const { projects, stale } = await collectProjects(cwd);
  return {
    projects,
    stale: stale.map((dir) => ({ file: dir, problem: 'registered but no longer a project' })),
  };
}

/**
 * One display line per project: a current-directory marker, the name, its path
 * relative to {@link cwd}, whether it's configured, and any running services.
 */
async function formatListing(listing: ProjectListing, cwd: string): Promise<string> {
  const { project, isCurrent } = listing;
  const marker = isCurrent ? '→' : ' ';
  const state = isUnconfigured(project) ? 'unconfigured' : 'configured';

  const running = await listRunningServices(project);
  const runningNote =
    running.length > 0
      ? `, running: ${running
          .map((service) => service.name)
          .sort()
          .join(', ')}`
      : '';

  return `${marker} ${project.name} — ${displayPath(cwd, project.dir)} (${state}${runningNote})`;
}

/** {@link target} relative to {@link cwd} when inside it, otherwise absolute with `~` for the home directory. */
function displayPath(cwd: string, target: string): string {
  const relative = path.relative(cwd, target);
  if (!isOutsideRoot(cwd, target)) {
    return relative || '.';
  }
  const home = os.homedir();
  return isOutsideRoot(home, target) ? target : path.join('~', path.relative(home, target));
}
