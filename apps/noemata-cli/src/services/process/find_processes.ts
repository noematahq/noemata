import { execFile } from 'node:child_process';
import { basename } from 'node:path';
import { promisify } from 'node:util';
import { SERVICE_KINDS, type ServiceKind } from '../service_kind.ts';
import {
  NOEMATA_MANAGED_ENV,
  NOEMATA_MANAGED_PROJECT_ENV,
  NOEMATA_MANAGED_SERVICE_ENV,
  NOEMATA_MANAGED_STOP_TIMEOUT_ENV,
} from './managed_env.ts';
import { isAlive, stopByGroup, stopByPid, type StopResult } from './pid_helpers.ts';
import {
  OWNER_STOP_TIMEOUT_MS,
  ownerStopTimeoutMs,
  stagedStopMs,
  WORKER_KILL_TIMEOUT_MS,
} from './shutdown_timing.ts';

const execFileAsync = promisify(execFile);

const PS_MAX_BUFFER = 16 * 1024 * 1024;

/** Internal subcommand a detached supervisor runs (see `spawn_supervisor.ts`). */
const SUPERVISE_SUBCOMMAND = '__supervise';

/**
 * Subcommands that run a long-lived, top-level session that the user started.
 * `noemata compose kill --all` sweeps them.
 *
 * `server` is not in the set. A `server` process is supervised by something
 * else, such as a container runtime, systemd, or a terminal that the operator
 * keeps open. That supervisor would start it again after a sweep by
 * process-table scan. A `server` is stopped by its orchestrator or by
 * `noemata compose stop`, which is scoped to a project the user named and finds the
 * process through the PID files that `server` registers.
 *
 * A new command that stays alive and that the user can sweep belongs in this
 * set. Commands that return while their event loop stays active also belong in
 * `main.ts`'s `KEEP_ALIVE_COMMANDS`. The two lists are separate,
 * because `KEEP_ALIVE_COMMANDS` also contains the internal `__supervise`
 * daemon, which is swept through its own kind and not as a session, and
 * `server`, which stays alive but is not swept.
 */
const SESSION_COMPOSE_SUBCOMMANDS = new Set(['up']);

/** Demo subcommands whose attached sessions `compose kill` can stop. */
const SESSION_DEMO_SUBCOMMANDS = new Set(['start']);

/**
 * Matches the noemata CLI entry as a *whole argv token* — either the dev
 * source entry (`…/noemata-cli/src/main.ts`) or an installed `noemata`
 * bin. Anchored so it only matches the executable token, never the same
 * string embedded inside a shell `-c` argument.
 */
const NOEMATA_ENTRY_TOKEN = /(?:noemata-cli\/(?:src|dist)\/main\.[cm]?[jt]s|(?:^|\/)noemata)$/;

/** Matches a `node` / `nodeXX` interpreter token (with or without a path). */
const NODE_EXE_TOKEN = /^node[0-9.]*$/;

/**
 * Matches the managed-worker marker (see `managed_env.ts`) in the
 * environment segment of a `ps -E` line. Bounded by whitespace/line ends
 * so it never matches inside `NOEMATA_MANAGED_PROJECT=…`.
 */
const MANAGED_MARKER = new RegExp(`(?:^|\\s)${NOEMATA_MANAGED_ENV}=1(?:\\s|$)`);
const MANAGED_PROJECT = new RegExp(`(?:^|\\s)${NOEMATA_MANAGED_PROJECT_ENV}=(\\S+)`);
const MANAGED_SERVICE = new RegExp(`(?:^|\\s)${NOEMATA_MANAGED_SERVICE_ENV}=(\\S+)`);
const MANAGED_STOP_TIMEOUT = new RegExp(
  `(?:^|\\s)${NOEMATA_MANAGED_STOP_TIMEOUT_ENV}=(\\d+)(?:\\s|$)`,
);

type NoemataProcessKind = 'supervisor' | 'session' | 'worker';

export interface NoemataProcess {
  pid: number;
  /** Process-group id — what a `worker` is group-killed by. */
  pgid: number;
  /** Parent pid — used to tell an orphaned worker from a live session's. */
  ppid: number;
  /**
   * `supervisor` = a detached respawn daemon; `session` = a top-level
   * session the user started (`compose up`); `worker` = a managed service
   * process (or a grandchild it spawned) discovered by its inherited env marker.
   */
  kind: NoemataProcessKind;
  /**
   * Command behind a `session`, with a bare invocation reported as `compose up`.
   */
  subcommand?: string;
  /** Service a supervisor owns; undefined for sessions and workers. */
  service?: ServiceKind;
  /** Project dir from `--project`/`-p` (sessions) or the env marker (workers). */
  projectDir?: string;
  /**
   * Milliseconds between SIGTERM and SIGKILL. Workers use their env marker's
   * value or {@link WORKER_KILL_TIMEOUT_MS}; sessions and supervisors use the
   * {@link ownerStopTimeoutMs} derived from their slowest worker.
   */
  stopTimeoutMs: number;
  /** Full command line, for display. */
  command: string;
}

/** One row of the argv pass (`ps -axww -o pid=,pgid=,ppid=,args=`). */
export interface ProcessRow {
  pid: number;
  pgid: number;
  ppid: number;
  command: string;
}

/**
 * Scan the system process table for running Noemata processes:
 * top-level `up` sessions and detached supervisors (by their argv entry
 * token), plus managed `worker`s and the grandchildren they spawned (by
 * an inherited env marker). Two `ps` passes are needed because macOS
 * only dumps a process's environment in a per-PID query, not a
 * full-table listing. Returns only live processes, excluding this one.
 */
export async function findNoemataProcesses(): Promise<NoemataProcess[]> {
  let rows: ProcessRow[];
  try {
    const { stdout } = await execFileAsync('ps', ['-axww', '-o', 'pid=,pgid=,ppid=,args='], {
      maxBuffer: PS_MAX_BUFFER,
    });
    rows = parseProcessRows(stdout);
  } catch {
    return [];
  }

  const managed = await readManagedWorkers(rows.map((r) => r.pid));

  return classifyNoemataProcesses(rows, managed).filter(
    (proc) => proc.pid !== process.pid && isAlive(proc.pid),
  );
}

/**
 * Per-PID env pass: ask `ps -E` for the environment of {@link pids} and
 * return the subset carrying the managed marker, mapped to their parsed
 * project dir. macOS suppresses env in a full-table listing, so the
 * explicit `-p` list is required. Returns an empty map on any failure.
 */
async function readManagedWorkers(pids: number[]): Promise<Map<number, ManagedWorker>> {
  if (pids.length === 0) {
    return new Map();
  }
  try {
    const { stdout } = await execFileAsync(
      'ps',
      ['-E', '-ww', '-p', pids.join(','), '-o', 'pid=,command='],
      { maxBuffer: PS_MAX_BUFFER },
    );
    return parseManagedWorkers(stdout);
  } catch {
    return new Map();
  }
}

/** Pure parse of the argv pass into {@link ProcessRow}s. Exposed for testing. */
export function parseProcessRows(stdout: string): ProcessRow[] {
  const rows: ProcessRow[] = [];
  for (const line of stdout.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (match) {
      rows.push({
        pid: Number(match[1]),
        pgid: Number(match[2]),
        ppid: Number(match[3]),
        command: match[4],
      });
    }
  }
  return rows;
}

export interface ManagedWorker {
  projectDir?: string;
  /** The marker's service, or `null` when it names none, as for a worker started by an older CLI. */
  service: ServiceKind | null;
  /** The marker's stop budget, or {@link WORKER_KILL_TIMEOUT_MS} when it records none. */
  stopTimeoutMs: number;
}

/**
 * Pure parse of the env pass (`ps -E … -o pid=,command=`): the PIDs whose
 * environment carries the managed marker, mapped to their project dir.
 * Exposed for testing.
 */
export function parseManagedWorkers(stdout: string): Map<number, ManagedWorker> {
  const out = new Map<number, ManagedWorker>();
  for (const line of stdout.split('\n')) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!match || !MANAGED_MARKER.test(match[2])) {
      continue;
    }
    const stopTimeout = MANAGED_STOP_TIMEOUT.exec(match[2])?.[1];
    const service = MANAGED_SERVICE.exec(match[2])?.[1];
    out.set(Number(match[1]), {
      projectDir: MANAGED_PROJECT.exec(match[2])?.[1],
      service: service !== undefined && isServiceKind(service) ? service : null,
      stopTimeoutMs: stopTimeout === undefined ? WORKER_KILL_TIMEOUT_MS : Number(stopTimeout),
    });
  }
  return out;
}

/**
 * Combine the two passes into Noemata process records. A row matching
 * the entry token is an `up`/`supervisor` (token wins); otherwise a row
 * whose PID carries the env marker is a `worker`. Owner budgets use the
 * slowest spawned worker's budget. Exposed for testing; callers should use
 * {@link findNoemataProcesses}, which also drops dead PIDs and the current
 * process.
 */
export function classifyNoemataProcesses(
  rows: ProcessRow[],
  managed: Map<number, ManagedWorker>,
): NoemataProcess[] {
  const out: NoemataProcess[] = [];
  const owners: NoemataProcess[] = [];
  const workersByOwner = new Map<number, ManagedWorker[]>();
  for (const row of rows) {
    const session = classifySession(row);
    if (session) {
      const owner = { ...session, stopTimeoutMs: OWNER_STOP_TIMEOUT_MS };
      owners.push(owner);
      out.push(owner);
      continue;
    }
    const worker = managed.get(row.pid);
    if (worker) {
      const { projectDir, stopTimeoutMs } = worker;
      out.push({ ...row, kind: 'worker', projectDir, stopTimeoutMs });
      workersByOwner.set(row.ppid, [...(workersByOwner.get(row.ppid) ?? []), worker]);
    }
  }
  for (const owner of owners) {
    const workers = workersByOwner.get(owner.pid);
    if (workers !== undefined) {
      owner.stopTimeoutMs = ownerStopTimeoutMs(stagedStopMs(workers));
    }
  }
  return out;
}

/**
 * Reduce marked worker processes to the distinct process groups worth
 * reaping, one representative each (preferring the group leader). A group
 * is dropped when an in-scope session already owns its PID-group
 * (stopping that session reaps it), or when its leader is still owned by
 * a surviving session we are not stopping. A leaderless group (its leader
 * already exited, grandchildren linger) is always reapable.
 */
export function reapableWorkerGroups(
  workers: NoemataProcess[],
  survivingSessionPids: Set<number>,
  inScopeSessionPids: Set<number>,
): NoemataProcess[] {
  const byPgid = new Map<number, NoemataProcess[]>();
  for (const worker of workers) {
    const group = byPgid.get(worker.pgid) ?? [];
    group.push(worker);
    byPgid.set(worker.pgid, group);
  }

  const reapable: NoemataProcess[] = [];
  for (const [pgid, members] of byPgid) {
    if (inScopeSessionPids.has(pgid)) {
      continue;
    }
    const leader = members.find((m) => m.pid === pgid);
    if (leader && survivingSessionPids.has(leader.ppid)) {
      continue;
    }
    reapable.push(leader ?? members[0]);
  }
  return reapable;
}

/** Classify a row as an `up` session or `supervisor` by its argv token, or undefined. */
function classifySession(row: ProcessRow): Omit<NoemataProcess, 'stopTimeoutMs'> | undefined {
  const tokens = row.command.split(/\s+/);
  const entryIdx = findEntryIndex(tokens);
  if (entryIdx === -1) {
    return undefined;
  }
  const command = tokens[entryIdx + 1];

  if (command === SUPERVISE_SUBCOMMAND) {
    const service = tokens[entryIdx + 2];
    if (!service || !isServiceKind(service)) {
      return undefined;
    }
    return { ...row, kind: 'supervisor', service, projectDir: parseProjectDir(row.command) };
  }

  // A bare invocation starts compose up; named sessions require both namespace and subcommand.
  const bare = command === undefined || command.startsWith('-');
  const subcommand = tokens[entryIdx + 2];
  if (
    bare ||
    (command === 'compose' &&
      subcommand !== undefined &&
      SESSION_COMPOSE_SUBCOMMANDS.has(subcommand))
  ) {
    return {
      ...row,
      kind: 'session',
      subcommand: 'compose up',
      projectDir: parseProjectDir(row.command),
    };
  }
  if (command === 'demo' && subcommand !== undefined && SESSION_DEMO_SUBCOMMANDS.has(subcommand)) {
    return {
      ...row,
      kind: 'session',
      subcommand: 'demo start',
      projectDir: parseProjectDir(row.command),
    };
  }

  return undefined;
}

/**
 * Index of the noemata entry token, or -1. Accepts the entry as the
 * very first token (a `noemata` bin or `./main.ts`), or as the script
 * argument of a `node` interpreter after any `-` interpreter flags.
 * Rejects entries that appear later in the line — e.g. quoted inside a
 * `zsh -c '… node … main.ts compose up …'` wrapper.
 */
function findEntryIndex(tokens: string[]): number {
  let i = 0;
  if (tokens[i] && NODE_EXE_TOKEN.test(basename(tokens[i]))) {
    i += 1;
    while (tokens[i]?.startsWith('-')) {
      i += 1;
    }
  }
  return tokens[i] && NOEMATA_ENTRY_TOKEN.test(tokens[i]) ? i : -1;
}

function parseProjectDir(command: string): string | undefined {
  return /(?:--project[=\s]+|\s-p\s+)(\S+)/.exec(command)?.[1];
}

function isServiceKind(value: string): value is ServiceKind {
  return (SERVICE_KINDS as readonly string[]).includes(value);
}

/**
 * Stop a Noemata process. Supervisors lead their own process group, and
 * a `worker` discovered by the env marker is reaped by its process
 * group too (so a `pnpm dev` worker takes its vite/server grandchildren
 * with it) — even if the original group leader has already exited, the
 * group persists while any member lives. An `up` session shares its
 * shell's group, so it's stopped by PID only — it handles SIGTERM by
 * shutting its own services down.
 */
export function stopNoemataProcess(proc: NoemataProcess): Promise<StopResult> {
  if (proc.kind === 'worker') {
    return stopByGroup(proc.pgid, { gracefulMs: proc.stopTimeoutMs });
  }
  return stopByPid(proc.pid, {
    groupKill: proc.kind === 'supervisor',
    gracefulMs: proc.stopTimeoutMs,
  });
}
