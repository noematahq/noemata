import * as clack from '@clack/prompts';
import type { Logger } from '@noemata/telemetry/logger';
import { runCLICommand } from '../run_cli_command.ts';
import { resolveProject } from '../project/resolve_project.ts';
import type { StaleRegistryEntry } from '../project/user_registry.ts';
import { registeredProjectsOrExit } from '../project/registered_projects_or_exit.ts';
import { readProjectStatus, type ProjectStatus } from './project_status.ts';
import type { ServiceState } from './service_states.ts';

/** Output of `noemata compose status --json`. */
interface StatusReport {
  projects: ProjectStatus[];
  /** Registry entries that do not resolve to a project. Empty without `--all`. */
  stale: StaleRegistryEntry[];
}

export async function runStatus(): Promise<void> {
  await runCLICommand(
    async ({ args, logger }) => {
      const json = args.values.json === true;
      const report = args.values.all
        ? await readRegisteredStatus(logger)
        : await readResolvedStatus(args.values.project, json, logger);

      if (json) {
        process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      } else {
        printReport(report);
      }
    },
    {
      usage: 'noemata compose status [--project <path> | --all] [--json]',
      description: 'Show whether each managed service is currently running.',
      options: {
        project: {
          type: 'string',
          short: 'p',
          description: 'Path to the project directory (defaults to the nearest ancestor).',
        },
        all: {
          type: 'boolean',
          short: 'a',
          default: false,
          description: 'Show every project registered in `~/.noemata/registry.json`.',
        },
        json: {
          type: 'boolean',
          default: false,
          description: 'Print the status as JSON on stdout.',
        },
      },
    },
  );
}

async function readResolvedStatus(
  projectDir: string | undefined,
  json: boolean,
  logger: Logger,
): Promise<StatusReport> {
  const project = await resolveProject({
    cwd: process.cwd(),
    interactive: !json && (process.stdin.isTTY ?? false),
    projectDir,
  });
  return { projects: [await readProjectStatus(project, logger)], stale: [] };
}

async function readRegisteredStatus(logger: Logger): Promise<StatusReport> {
  const registered = await registeredProjectsOrExit();
  const projects = await Promise.all(
    registered.projects.map((project) => readProjectStatus(project, logger)),
  );
  return { projects, stale: registered.stale };
}

function printReport({ projects, stale }: StatusReport): void {
  for (const status of projects) {
    clack.intro(`Status: ${status.name}`);
    for (const service of status.services) {
      printService(service);
    }
    if (status.server_url !== null) {
      clack.log.info(`UI at ${status.server_url}`);
    }
    clack.outro(`Logs in ${status.log_dir}`);
  }
  for (const { file, problem } of stale) {
    clack.log.warn(`${file} — ${problem}`);
  }
}

function printService(service: ServiceState): void {
  const name = service.service;
  switch (service.state) {
    case 'running': {
      clack.log.success(
        `${name}: running (pid ${service.worker.pid}${supervisorNote(service.supervisor)}, started ${service.worker.started_at})`,
      );
      return;
    }
    case 'stale': {
      clack.log.warn(
        `${name}: stale PID file (pid ${service.worker.pid} not alive)${supervisorNote(service.supervisor)}.`,
      );
      return;
    }
    case 'starting': {
      clack.log.warn(
        `${name}: supervisor alive (pid ${service.supervisor.pid}) but worker not started yet.`,
      );
      return;
    }
    case 'stopped': {
      clack.log.info(`${name}: not running.`);
      return;
    }
    case 'unmanaged': {
      clack.log.info(`${name}: not managed by Noemata (external or not configured).`);
      return;
    }
  }
}

function supervisorNote(supervisor: { pid: number } | null): string {
  return supervisor === null ? '' : `, supervisor pid ${supervisor.pid}`;
}
