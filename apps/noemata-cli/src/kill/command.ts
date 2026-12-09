import path from 'node:path';
import * as clack from '@clack/prompts';
import { runCLICommand } from '../run_cli_command.ts';
import {
  findNoemataProcesses,
  reapableWorkerGroups,
  stopNoemataProcess,
  type NoemataProcess,
} from '../services/process/find_processes.ts';
import { logStopResult } from '../services/process/running.ts';
import { stopProjectAgentTurns } from '../services/process/stop_project_agent_turns.ts';
import { answerOrExit } from '../util/answer_or_exit.ts';

export async function runKill(): Promise<void> {
  await runCLICommand(
    async ({ args }) => {
      const includeSessions = Boolean(args.values.all);
      const projectDir = args.values.project ? path.resolve(args.values.project) : undefined;
      await sweep({ includeSessions, interactive: process.stdin.isTTY ?? false, projectDir });
    },
    {
      usage: 'noemata compose kill [--all] [--project <path>]',
      description:
        'Scans the process table for stray Noemata processes across projects and worktrees, including daemons ' +
        'left by deleted worktrees and backgrounded `compose up` sessions. Stops detached supervisors by default; pass ' +
        '`--all` to include top-level `noemata compose up` sessions. Also stops agent turns for affected projects and ' +
        'the directory passed to `--project`. Set `--project` to limit the search to one project.',
      options: {
        all: {
          type: 'boolean',
          default: false,
          description:
            'Also stop top-level `noemata compose up` sessions. Stop `noemata server` through its supervisor or with `noemata compose stop`.',
        },
        project: {
          type: 'string',
          short: 'p',
          description:
            'Only stop processes belonging to this project directory (defaults to every project).',
        },
      },
    },
  );
}

interface SweepOptions {
  includeSessions: boolean;
  interactive: boolean;
  /** Project directory that limits the sweep to matching process records. */
  projectDir?: string;
}

/**
 * Finds Noemata processes and stops the selected processes. Interactive mode
 * preselects matching processes; non-interactive mode stops every match.
 *
 * By default, the sweep includes detached supervisors and orphaned worker
 * groups. `--all` also includes top-level `compose up` sessions. Worker groups owned
 * by a surviving session are excluded. Groups covered by an in-scope supervisor
 * are not listed separately.
 */
async function sweep(options: SweepOptions): Promise<void> {
  const all = await findNoemataProcesses();
  const supervisors = all.filter((p) => p.kind === 'supervisor');
  const topLevel = all.filter((p) => p.kind === 'session');
  const workers = all.filter((p) => p.kind === 'worker');

  const sessions = options.includeSessions ? [...supervisors, ...topLevel] : supervisors;
  const inScopeSessionPids = new Set(sessions.map((p) => p.pid));
  // Supervisors are always in scope. Without `--all`, top-level `compose up` sessions
  // and their workers remain running.
  const survivingSessionPids = new Set(options.includeSessions ? [] : topLevel.map((p) => p.pid));
  const orphanWorkers = reapableWorkerGroups(workers, survivingSessionPids, inScopeSessionPids);

  const inScopeAll = [...sessions, ...orphanWorkers];
  // Agent turns are scoped by project directory. Stop turns for the requested
  // project separately from the process scan.
  if (options.projectDir) {
    await stopProjectAgentTurns(options.projectDir);
  }

  const inScope = options.projectDir
    ? inScopeAll.filter(
        (proc) =>
          proc.projectDir !== undefined && path.resolve(proc.projectDir) === options.projectDir,
      )
    : inScopeAll;
  if (inScope.length === 0) {
    const scopeHint = options.projectDir ? ` for project ${options.projectDir}` : '';
    const allHint = options.includeSessions ? '' : ' (use --all to include `compose up` sessions)';
    clack.log.info(`No stray Noemata processes found${scopeHint}${allHint}.`);
    return;
  }

  const selected = options.interactive ? await pick(inScope) : inScope;
  if (selected.length === 0) {
    clack.log.info('Nothing selected.');
    return;
  }

  // Stop supervisors and `compose up` processes before their workers. Reap remaining
  // worker processes afterward.
  await stopProcesses(selected.filter((p) => p.kind !== 'worker'));
  await stopProcesses(selected.filter((p) => p.kind === 'worker'));
  const projectDirs = new Set(
    selected.flatMap((proc) => (proc.projectDir ? [path.resolve(proc.projectDir)] : [])),
  );
  await Promise.all([...projectDirs].map((projectDir) => stopProjectAgentTurns(projectDir)));
}

async function stopProcesses(procs: NoemataProcess[]): Promise<void> {
  // Log each stop failure and continue with the remaining processes.
  await Promise.all(
    procs.map(async (proc) => {
      const label = describe(proc);
      clack.log.info(`Stopping ${label}…`);
      try {
        const { graceful } = await stopNoemataProcess(proc);
        logStopResult(label, graceful);
      } catch (err) {
        clack.log.warn(`${label}: could not stop (${(err as Error).message}).`);
      }
    }),
  );
}

async function pick(found: NoemataProcess[]): Promise<NoemataProcess[]> {
  const choice = answerOrExit(
    await clack.multiselect<number>({
      message: `Found ${found.length} Noemata process(es). Select which to stop:`,
      options: found.map((proc, index) => ({
        value: index,
        label: describe(proc),
        hint: proc.projectDir ?? 'unknown project',
      })),
      initialValues: found.map((_, index) => index),
      required: false,
    }),
  );
  return choice.map((index) => found[index]);
}

function describe(proc: NoemataProcess): string {
  const what =
    proc.kind === 'supervisor'
      ? `supervisor (${proc.service})`
      : proc.kind === 'worker'
        ? 'worker group'
        : `${proc.subcommand ?? 'compose up'} session`;
  const where = proc.projectDir ? `, ${proc.projectDir}` : '';
  return `${what} (pid ${proc.pid}${where})`;
}
