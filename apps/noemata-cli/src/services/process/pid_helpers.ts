import fsp from 'node:fs/promises';
import type { ServiceKind } from '../service_kind.ts';
import { OWNER_STOP_TIMEOUT_MS } from './shutdown_timing.ts';

export interface PidData {
  service: ServiceKind;
  pid: number;
  startedAt: string;
  /**
   * How long a stop waits for this process to exit before it sends SIGKILL:
   * the worker's `workerStopTimeoutMs`, or the owner's `ownerStopTimeoutMs`.
   */
  stopTimeoutMs: number;
  /**
   * Set on *supervisor* PID files. `true` for a detached supervisor
   * (its own process group — safe to group-kill); `false` for the
   * attached `up` process (shares the user's shell group). Absent on
   * worker PID files.
   */
  detached?: boolean;
  /**
   * Set on *worker* PID files when the worker was spawned as its own
   * process-group leader (attached mode, see `run_attached.ts`). Such a
   * worker can be reaped with a group-kill — `pid` is the group leader —
   * so an orphan sweep takes its grandchildren (e.g. `pnpm dev` → vite)
   * with it. Absent/`false` for workers that share a supervisor's group.
   */
  groupLeader?: boolean;
}

export interface ServiceStatus {
  running: boolean;
  data?: PidData;
}

/**
 * Default grace before SIGKILL, for every caller that doesn't name one.
 *
 * Taken from the shutdown chain rather than picked here: an owner (`up`, a
 * supervisor) may spend up to {@link OWNER_STOP_TIMEOUT_MS} stopping its own
 * workers, so anything shorter SIGKILLs services part-way through a stop that
 * was about to succeed. Callers use the budget recorded in a PID file or env
 * marker when available. A worker without a recorded budget gets
 * `WORKER_KILL_TIMEOUT_MS` because no worker beneath it needs time to stop.
 * The wait is a
 * ceiling, not a cost: every path polls and returns as soon as the process is
 * gone.
 */
const DEFAULT_GRACEFUL_MS = OWNER_STOP_TIMEOUT_MS;
const DEFAULT_KILL_MS = 2_000;
const POLL_INTERVAL_MS = 250;

/**
 * Write {@link data} to {@link pidFile} as a JSON blob. The directory
 * must already exist; callers (the supervisor, `run_attached`) ensure
 * that ahead of time.
 */
export async function writePidFile(pidFile: string, data: PidData): Promise<void> {
  await fsp.writeFile(pidFile, `${JSON.stringify(data, null, 2)}\n`, 'utf-8');
}

/**
 * Inspect {@link pidFile} and decide whether the process it points at
 * is alive. The PID file is missing (`running: false`, no `data`),
 * present but stale (`running: false`, `data` populated), or present
 * and live (`running: true`).
 */
export async function readStatus(pidFile: string): Promise<ServiceStatus> {
  let raw: string;
  try {
    raw = await fsp.readFile(pidFile, 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { running: false };
    }
    throw err;
  }

  let data: PidData;
  try {
    data = JSON.parse(raw) as PidData;
  } catch {
    return { running: false };
  }

  return { running: isAlive(data.pid), data };
}

/**
 * Deliver {@link signal} to {@link pid} (or, when {@link group} is set,
 * to the whole process group led by {@link pid} via the negative-PID
 * convention). ESRCH (process already gone) is swallowed; everything
 * else propagates.
 */
function killPid(pid: number, signal: NodeJS.Signals, group: boolean): void {
  try {
    process.kill(group ? -pid : pid, signal);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ESRCH') {
      throw err;
    }
  }
}

export async function deletePidFile(pidFile: string): Promise<void> {
  await fsp.rm(pidFile, { force: true });
}

export interface StopResult {
  /** True if the process exited on its own; false if we had to SIGKILL. */
  graceful: boolean;
}

export interface StopOptions {
  gracefulMs?: number;
  killMs?: number;
  /**
   * Escalate the SIGKILL to the whole process group (negative PID).
   * Only safe for detached leaders that own their own process group —
   * i.e. supervisors spawned with `detached: true`. Never set this for
   * a worker, whose group is shared with the attached `up` session.
   */
  groupKill?: boolean;
}

/**
 * SIGTERM {@link pid}, wait up to `gracefulMs` for it to exit, escalate
 * to SIGKILL otherwise. With {@link StopOptions.groupKill}, the SIGKILL
 * targets the leader's whole process group so detached children
 * (workers, grandchildren) die with it.
 */
export async function stopByPid(pid: number, opts: StopOptions = {}): Promise<StopResult> {
  const gracefulMs = opts.gracefulMs ?? DEFAULT_GRACEFUL_MS;
  const killMs = opts.killMs ?? DEFAULT_KILL_MS;

  killPid(pid, 'SIGTERM', false);
  const graceful = await waitForExit(pid, gracefulMs);
  if (!graceful) {
    killPid(pid, 'SIGKILL', false);
    if (opts.groupKill) {
      // Also sweep the leader's group so detached children (the worker,
      // its grandchildren) die with it. Harmless no-op (ESRCH) when the
      // PID isn't a group leader.
      killPid(pid, 'SIGKILL', true);
    }
    await waitForExit(pid, killMs);
  }
  return { graceful };
}

/**
 * Stop a whole process group led by {@link pgid}: SIGTERM the group,
 * wait up to `gracefulMs` for *every* member to exit, then SIGKILL the
 * group. Unlike {@link stopByPid} this targets the group from the start
 * and waits on group liveness, so it correctly reaps grandchildren even
 * when the original leader has already exited (the group lives while any
 * member does). Use for marked worker groups discovered by `kill`.
 */
export async function stopByGroup(pgid: number, opts: StopOptions = {}): Promise<StopResult> {
  // Guard the negative-PID convention: `process.kill(-0, …)` signals the
  // caller's OWN process group and `process.kill(-1, …)` broadcasts to
  // every process we may signal. A real worker group leader is always a
  // normal PID (> 1); anything else is a bug, not something to signal.
  if (pgid <= 1) {
    throw new Error(`refusing to group-kill unsafe pgid ${pgid}`);
  }

  const gracefulMs = opts.gracefulMs ?? DEFAULT_GRACEFUL_MS;
  const killMs = opts.killMs ?? DEFAULT_KILL_MS;

  killPid(pgid, 'SIGTERM', true);
  const graceful = await waitForExit(-pgid, gracefulMs);
  if (!graceful) {
    killPid(pgid, 'SIGKILL', true);
    await waitForExit(-pgid, killMs);
  }
  return { graceful };
}

/**
 * Whether a `process.kill` target is alive. Signal 0 delivers nothing but
 * still runs the kernel's existence + permission checks. {@link target}
 * is a PID to test a single process, or a negative PGID to test a whole
 * process group (alive while any member is). Succeeds → alive; ESRCH →
 * gone; EPERM → exists but not ours (still alive).
 */
export function isAlive(target: number): boolean {
  try {
    process.kill(target, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Poll {@link isAlive} until {@link target} is gone or {@link timeoutMs}
 * elapses. Pass a PID to await one process, or a negative PGID to await a
 * whole group draining.
 */
async function waitForExit(target: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isAlive(target)) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
  return !isAlive(target);
}
