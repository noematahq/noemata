import { execFileSync } from 'node:child_process';
import { sep } from 'node:path';
import { cwdForPids } from '../services/process/find_listeners.ts';

/** Largest `ps` listing we'll buffer (matches the process-finder budget). */
const PS_MAX_BUFFER = 16 * 1024 * 1024;

/** A process discovered by matching its command line, with its cwd attached. */
export interface CommandProcess {
  pid: number;
  command: string;
  /** Working directory of the process, if resolvable. */
  cwd: string | null;
}

/** A process to terminate, identified by PID with a human-readable label. */
export interface KillTarget {
  pid: number;
  label: string;
}

/** Minimal logger surface so this module stays decoupled from telemetry. */
interface CleanupLogger {
  info(message: string): void;
  warn(message: string): void;
}

/**
 * Pure parse of `ps -axww -o pid=,args=` into `{ pid, command }` rows whose
 * command line matches any of `patterns`. Excludes this process and its parent.
 * Exposed for testing.
 */
export function parseCommandProcesses(
  stdout: string,
  patterns: RegExp[],
): Array<{ pid: number; command: string }> {
  const out: Array<{ pid: number; command: string }> = [];
  for (const line of stdout.split('\n')) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!match) {
      continue;
    }
    const pid = Number(match[1]);
    const command = match[2];
    if (
      pid !== process.pid &&
      pid !== process.ppid &&
      patterns.some((pattern) => pattern.test(command))
    ) {
      out.push({ pid, command });
    }
  }
  return out;
}

/**
 * Processes whose command line matches any of `patterns`, with their working
 * directory attached. Used to find port-less worktree processes — the
 * Playwright MCP and Storybook — which `findListenersOnPorts` can't see.
 */
export function findProcessesByCommand(patterns: RegExp[]): CommandProcess[] {
  let stdout: string;
  try {
    stdout = execFileSync('ps', ['-axww', '-o', 'pid=,args='], {
      encoding: 'utf8',
      maxBuffer: PS_MAX_BUFFER,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return [];
  }
  const matched = parseCommandProcesses(stdout, patterns);
  const cwds = cwdForPids([...new Set(matched.map((entry) => entry.pid))]);
  return matched.map((entry) => ({ ...entry, cwd: cwds.get(entry.pid) ?? null }));
}

/** True when `path` is `dir` or nested under it. */
export function isUnder(path: string, dir: string): boolean {
  return path === dir || path.startsWith(`${dir}${sep}`);
}

/**
 * Sends SIGTERM to each target (deduplicated by PID), logging the outcome. In
 * `dryRun` mode it only reports what it would kill. Returns the set of PIDs it
 * signalled (or would, under `dryRun`), so callers can avoid double-killing a
 * process already handled by another stop path.
 */
export function killProcesses(
  targets: KillTarget[],
  options: { dryRun: boolean; logger: CleanupLogger; skip?: Set<number> },
): Set<number> {
  const seen = new Set<number>();
  for (const target of targets) {
    if (seen.has(target.pid) || options.skip?.has(target.pid)) {
      continue;
    }
    seen.add(target.pid);
    if (options.dryRun) {
      options.logger.info(`[dry-run] would kill ${target.label}`);
      continue;
    }
    try {
      process.kill(target.pid, 'SIGTERM');
      options.logger.info(`Killed ${target.label}`);
    } catch (error) {
      options.logger.warn(`Failed to kill pid ${target.pid}: ${(error as Error).message}`);
    }
  }
  return seen;
}
