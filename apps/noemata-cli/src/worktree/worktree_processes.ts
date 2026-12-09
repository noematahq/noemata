import { allWorktreePorts, worktreePorts } from '@noemata/workspace/worktree.ts';
import {
  findNoemataProcesses,
  reapableWorkerGroups,
  stopNoemataProcess,
  type NoemataProcess,
} from '../services/process/find_processes.ts';
import {
  cwdForPids,
  findListenersOnPorts,
  type PortListener,
} from '../services/process/find_listeners.ts';
import {
  findProcessesByCommand,
  isUnder,
  killProcesses,
  type CommandProcess,
  type KillTarget,
} from './process_cleanup.ts';

/** Command-line markers for the port-less processes a worktree leaves behind. */
const PLAYWRIGHT_PATTERN = /@playwright\/mcp|playwright-mcp/;
const STORYBOOK_PATTERN = /storybook/;

/** Minimal context the process actions need: a dry-run flag and a logger. */
export interface ProcessActionContext {
  dryRun: boolean;
  logger: { info(message: string): void; warn(message: string): void };
}

/** A worktree identified by name, with its directory when known. */
export interface WorktreeTarget {
  name: string;
  /** Worktree directory, used to scope process matching. `null` if only a name is known. */
  path: string | null;
}

/** A Noemata process with its working directory attached, for cwd-based scoping. */
export type ScannedNoemataProcess = NoemataProcess & { cwd: string | null };

/**
 * A single host-wide process scan, bucketed per worktree on demand. Taken once
 * so a picker that inspects many worktrees doesn't re-scan the process table
 * for each one.
 */
export interface ProcessScan {
  /** Dev servers listening on any worktree port. */
  listeners: PortListener[];
  /** The Noemata server/supervisor/worker stack, machine-wide, with cwds. */
  noemata: ScannedNoemataProcess[];
  /** Port-less worktree processes (Storybook, Playwright MCP) by command + cwd. */
  commands: CommandProcess[];
}

/** The processes from a scan that belong to one worktree. */
export interface WorktreeProcesses {
  listeners: PortListener[];
  noemata: ScannedNoemataProcess[];
  commands: CommandProcess[];
}

/** Scan the host once for every process class a worktree action might reap. */
export async function scanProcesses(): Promise<ProcessScan> {
  const noemata = await findNoemataProcesses();
  // Attach each process's cwd: an `up` session records its `--project` as a
  // path relative to its cwd, so projectDir alone can't be matched to a worktree
  // — its cwd can.
  const cwds = cwdForPids(noemata.map((proc) => proc.pid));
  return {
    listeners: findListenersOnPorts(allWorktreePorts()),
    noemata: noemata.map((proc) => ({ ...proc, cwd: cwds.get(proc.pid) ?? null })),
    commands: findProcessesByCommand([PLAYWRIGHT_PATTERN, STORYBOOK_PATTERN]),
  };
}

/**
 * Bucket a scan to the processes owned by a worktree. Listeners are matched by
 * the worktree's deterministic ports (with a cwd guard against a rare offset
 * collision); the Noemata stack by its `--project`/marker dir; Storybook and
 * Playwright by their working directory.
 */
export function processesForWorktree(scan: ProcessScan, target: WorktreeTarget): WorktreeProcesses {
  const { server, storybook, website } = worktreePorts(target.name);
  const ports = new Set([server, storybook, website]);
  const path = target.path;
  const inWorktree = (candidate: string | null): boolean =>
    path !== null && candidate !== null && isUnder(candidate, path);

  const listeners = scan.listeners.filter(
    // The port already identifies the worktree; the cwd guard only rules out a
    // rare offset collision, so an unknown cwd (or a name-only target) still matches.
    (listener) =>
      ports.has(listener.port) &&
      (path === null || listener.cwd === null || isUnder(listener.cwd, path)),
  );
  // Match the Noemata stack by cwd (reliable for `up` sessions whose
  // `--project` is relative), falling back to an absolute project dir.
  const noemata = scan.noemata.filter(
    (proc) =>
      inWorktree(proc.cwd) ||
      (proc.projectDir?.startsWith('/') === true && inWorktree(proc.projectDir)),
  );
  const commands = scan.commands.filter((proc) => inWorktree(proc.cwd));
  return { listeners, noemata, commands };
}

/** Whether a worktree has any running process worth reaping. */
export function hasRunningProcesses(procs: WorktreeProcesses): boolean {
  return procs.listeners.length + procs.noemata.length + procs.commands.length > 0;
}

function commandKind(command: string): string {
  return PLAYWRIGHT_PATTERN.test(command) ? 'playwright' : 'storybook';
}

/**
 * The distinct, human-readable names of a worktree's running processes — e.g.
 * `['server', 'storybook', 'playwright']` or `['clickhouse', 'collector']` —
 * for showing the user what `worktree:kill` would stop.
 */
export function runningProcessNames(procs: WorktreeProcesses, target: WorktreeTarget): string[] {
  const { server, storybook, website } = worktreePorts(target.name);
  const portName = new Map<number, string>([
    [server, 'server'],
    [storybook, 'storybook'],
    [website, 'website'],
  ]);
  const names = new Set<string>();
  for (const listener of procs.listeners) {
    names.add(portName.get(listener.port) ?? 'server');
  }
  for (const proc of procs.noemata) {
    names.add(proc.service ?? proc.subcommand ?? proc.kind);
  }
  for (const proc of procs.commands) {
    names.add(commandKind(proc.command));
  }
  return [...names].sort();
}

function listenerTarget(listener: PortListener): KillTarget {
  return {
    pid: listener.pid,
    label: `pid ${listener.pid} (${listener.command}) on port ${listener.port}`,
  };
}

function commandTarget(proc: CommandProcess): KillTarget {
  return { pid: proc.pid, label: `pid ${proc.pid} (${commandKind(proc.command)})` };
}

/** Stop each given Noemata process gracefully, recording its PID in `handled`. */
async function stopNoemataProcs(
  procs: NoemataProcess[],
  context: ProcessActionContext,
  handled: Set<number>,
): Promise<void> {
  await Promise.all(
    procs.map(async (proc) => {
      handled.add(proc.pid);
      const label = `${proc.subcommand ?? proc.kind}${proc.service ? ` (${proc.service})` : ''} pid ${proc.pid}`;
      if (context.dryRun) {
        context.logger.info(`[dry-run] would stop ${label}`);
        return;
      }
      try {
        await stopNoemataProcess(proc);
        context.logger.info(`Stopped ${label}`);
      } catch (error) {
        context.logger.warn(`Failed to stop ${label}: ${(error as Error).message}`);
      }
    }),
  );
}

/**
 * Stop a worktree's processes the way `noemata compose kill` does, then SIGTERM the
 * remaining port and command processes. Returns the distinct PIDs acted on.
 *
 * Ordering matters: a detached supervisor *respawns* its worker if the worker is
 * killed while the supervisor still lives. So sessions (supervisors + `up`,
 * which tear their own groups down) are stopped **first**; only then are leftover
 * worker groups reaped (via {@link reapableWorkerGroups}, which skips groups a
 * stopped session already owns). A concurrent stop would race the respawn and
 * leave a fresh, untracked worker alive — the "it keeps coming back" bug.
 */
export async function killWorktreeProcesses(
  procs: WorktreeProcesses,
  context: ProcessActionContext,
): Promise<Set<number>> {
  const handled = new Set<number>();

  const sessions = procs.noemata.filter((proc) => proc.kind !== 'worker');
  const workers = procs.noemata.filter((proc) => proc.kind === 'worker');
  await stopNoemataProcs(sessions, context, handled);

  // No session survives, so every worker group not already reaped by a stopped
  // session's group kill is fair game.
  const inScopeSessionPids = new Set(sessions.map((proc) => proc.pid));
  const orphanWorkers = reapableWorkerGroups(workers, new Set(), inScopeSessionPids);
  await stopNoemataProcs(orphanWorkers, context, handled);

  const targets: KillTarget[] = [
    ...procs.listeners.map(listenerTarget),
    ...procs.commands.map(commandTarget),
  ];
  const killed = killProcesses(targets, {
    dryRun: context.dryRun,
    logger: context.logger,
    skip: handled,
  });
  return new Set([...handled, ...killed]);
}
