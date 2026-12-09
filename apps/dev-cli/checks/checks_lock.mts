import {
  spawn,
  type ChildProcess,
  type ChildProcessByStdio,
  type SpawnOptions,
} from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { linkSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { ChecksLockTimeoutError } from './checks_lock_errors.mts';
import { gitCommonDir, rootDir } from './git_state.mts';

/**
 * A lock that lets one heavy check run (`pnpm all`, `pnpm test:run`,
 * `pnpm test:integration`, `pnpm pre-push`) execute at a time across every
 * worktree of this repository. Each run sizes its parallelism to the whole
 * machine. Concurrent runs from several agent sessions oversubscribe the CPU
 * and push timing-sensitive tests past their timeouts.
 *
 * Other scripts that need an idle machine, such as benchmarks, take the lock
 * for one measurement at a time with {@link withChecksLock}.
 *
 * The lock is a JSON file under the git common dir, which all worktrees share.
 * Children started through {@link ChecksLockLease.spawn} run in their own
 * process groups, which the lock file records. The lock stays held while the
 * owner process or any process in a recorded group is alive, so workers that
 * outlive a killed owner keep other runs waiting. A run that finds the lock
 * held polls until it is free or {@link CHECKS_LOCK_TIMEOUT_MS} passes. A lock
 * whose owner and process groups have all exited is removed by the next run
 * that finds it.
 */
const CHECKS_LOCK_TIMEOUT_MS = 5 * 60_000;

const CHECKS_LOCK_POLL_MS = 500;
const CHECKS_LOCK_FILE = 'noemata-checks.lock';

/**
 * The environment variable that passes the holder's token to its child
 * processes. A check script whose inherited token matches the lock file, such as
 * `pnpm all` started by `pnpm pre-push`, runs under the parent's lock without
 * waiting.
 */
const CHECKS_LOCK_ENV = 'NOEMATA_CHECKS_LOCK_TOKEN';

/** The contents of the lock file. */
export interface ChecksLockOwner {
  readonly token: string;
  readonly pid: number;
  /** The command that holds the lock, e.g. `pnpm pre-push`. */
  readonly command: string;
  /** The root of the worktree the command runs in. */
  readonly worktree: string;
  /** ISO timestamp of when the lock was acquired. */
  readonly started_at: string;
  /**
   * The process group IDs of the children started under the lock, by the
   * owner or by check scripts that inherited its token. Lock files written by
   * checkouts that predate the field have none.
   */
  readonly process_groups: readonly number[];
}

export type ChecksLockAttempt =
  { readonly acquired: true } | { readonly acquired: false; readonly holder: ChecksLockOwner };

export interface WaitForChecksLockOptions {
  readonly lockPath: string;
  readonly owner: ChecksLockOwner;
  readonly timeoutMs: number;
  readonly pollMs: number;
  /** Whether the owner process or one of its process groups is still alive. */
  readonly isHeld: (holder: ChecksLockOwner) => boolean;
  /** Receives one progress line per holder the run waits on, and one on acquiring. */
  readonly report: (line: string) => void;
}

function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error;
}

/**
 * Whether `target` exists, as a pid or as a negated process group ID. A process
 * owned by another user counts.
 */
function signalReaches(target: number): boolean {
  try {
    process.kill(target, 0);
    return true;
  } catch (error) {
    return isErrnoException(error) && error.code === 'EPERM';
  }
}

/** A pid or process group ID that `kill` can address on its own; 0 and 1 address whole sets of processes. */
function isAddressableId(id: unknown): id is number {
  return typeof id === 'number' && Number.isInteger(id) && id > 1;
}

function isProcessGroupAlive(group: number): boolean {
  return signalReaches(-group);
}

/** Whether the owner process of the lock, or a process in one of its process groups, is alive. */
export function isChecksLockHeld(holder: ChecksLockOwner): boolean {
  return signalReaches(holder.pid) || holder.process_groups.some(isProcessGroupAlive);
}

/** Writes the owner record to `filePath`. */
function writeOwnerRecord(filePath: string, owner: ChecksLockOwner): void {
  writeFileSync(filePath, `${JSON.stringify(owner, null, 2)}\n`);
}

/**
 * The lock file's owner, `null` when the file is missing, or `'corrupt'` when
 * its contents are not an owner record.
 */
export function readChecksLockOwner(lockPath: string): ChecksLockOwner | null | 'corrupt' {
  let text: string;
  try {
    text = readFileSync(lockPath, 'utf8');
  } catch (error) {
    if (isErrnoException(error) && error.code === 'ENOENT') {
      return null;
    }
    throw error;
  }
  let record: Partial<ChecksLockOwner>;
  try {
    record = JSON.parse(text) as Partial<ChecksLockOwner>;
  } catch {
    return 'corrupt';
  }
  if (typeof record.token !== 'string' || !isAddressableId(record.pid)) {
    return 'corrupt';
  }
  const groups = record.process_groups ?? [];
  if (!Array.isArray(groups) || !groups.every(isAddressableId)) {
    return 'corrupt';
  }
  return { ...(record as ChecksLockOwner), process_groups: groups };
}

/** Removes the lock file when `token` still owns it. */
export function releaseChecksLock(lockPath: string, token: string): void {
  const owner = readChecksLockOwner(lockPath);
  if (owner !== null && owner !== 'corrupt' && owner.token === token) {
    rmSync(lockPath, { force: true });
  }
}

/**
 * Removes the lock file when `token` still owns it and no process in its
 * recorded process groups is alive, including groups that check scripts under
 * an inherited token recorded.
 */
function releaseIdleChecksLock(lockPath: string, token: string): void {
  const owner = readChecksLockOwner(lockPath);
  if (
    owner !== null &&
    owner !== 'corrupt' &&
    owner.token === token &&
    !owner.process_groups.some(isProcessGroupAlive)
  ) {
    rmSync(lockPath, { force: true });
  }
}

/**
 * Records `group` in the lock file when `token` still owns it, and drops the
 * recorded groups that have no live process. The record is renamed into place,
 * so a concurrent reader sees the old or the new record in full.
 */
function addChecksLockProcessGroup(lockPath: string, token: string, group: number): void {
  const owner = readChecksLockOwner(lockPath);
  if (owner === null || owner === 'corrupt' || owner.token !== token) {
    return;
  }
  const staging = `${lockPath}.${token}.${process.pid}`;
  writeOwnerRecord(staging, {
    ...owner,
    process_groups: [...owner.process_groups.filter(isProcessGroupAlive), group],
  });
  renameSync(staging, lockPath);
}

/**
 * Creates the lock file for `owner` unless a live process holds it. A lock
 * whose owner and process groups have exited, or one that cannot be parsed, is
 * removed and the attempt repeated.
 *
 * The owner record is written to a staging file and hard-linked into place,
 * because `link` fails with `EEXIST` when the lock exists and never exposes a
 * partly written file to a concurrent reader. Two runs that remove the same
 * dead lock at once can delete the lock one of them has just taken, between a
 * read and an unlink; both then run, as they would without the lock.
 */
export function tryAcquireChecksLock(
  lockPath: string,
  owner: ChecksLockOwner,
  isHeld: (holder: ChecksLockOwner) => boolean,
): ChecksLockAttempt {
  const staging = `${lockPath}.${owner.token}`;
  writeOwnerRecord(staging, owner);
  try {
    // Bounded: each extra attempt follows the removal of a dead or corrupt lock.
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        linkSync(staging, lockPath);
        return { acquired: true };
      } catch (error) {
        if (!isErrnoException(error) || error.code !== 'EEXIST') {
          throw error;
        }
      }

      const holder = readChecksLockOwner(lockPath);
      if (holder === 'corrupt') {
        rmSync(lockPath, { force: true });
      } else if (holder !== null) {
        if (isHeld(holder)) {
          return { acquired: false, holder };
        }
        releaseChecksLock(lockPath, holder.token);
      }
    }
    throw new Error(`Could not acquire ${lockPath}: it kept changing between attempts`);
  } finally {
    rmSync(staging, { force: true });
  }
}

/** Formats a duration as `42s` or `3m 05s`. */
export function formatWait(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) {
    return `${seconds}s`;
  }
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
}

function describeHolder(holder: ChecksLockOwner, now: number): string {
  const held = formatWait(now - Date.parse(holder.started_at));
  return `\`${holder.command}\` in ${holder.worktree} (pid ${holder.pid}, running ${held})`;
}

/** How to clear the lock by hand when its holder is not a check run. */
function describeManualRelease(holder: ChecksLockOwner, lockPath: string): string {
  if (holder.process_groups.length === 0) {
    return `If pid ${holder.pid} is not a check run, delete ${lockPath}.`;
  }
  const kills = holder.process_groups.map((group) => `kill -TERM -${group}`).join('; ');
  return (
    `The lock stays held while pid ${holder.pid} or a process in its process groups ` +
    `(${holder.process_groups.join(', ')}) is alive. If they are not a check run, stop ` +
    `them with \`${kills}\`, or delete ${lockPath}.`
  );
}

/**
 * Polls until the lock is acquired for `options.owner`. Rejects with
 * {@link ChecksLockTimeoutError} once `options.timeoutMs` has passed.
 */
export function waitForChecksLock(options: WaitForChecksLockOptions): Promise<void> {
  const { lockPath, owner, timeoutMs, pollMs, isHeld, report } = options;
  const start = Date.now();
  let reportedToken: string | undefined;

  return new Promise<void>((resolve, reject) => {
    const poll = () => {
      let attempt: ChecksLockAttempt;
      try {
        attempt = tryAcquireChecksLock(lockPath, owner, isHeld);
      } catch (error) {
        reject(error);
        return;
      }

      const now = Date.now();
      const waited = now - start;
      if (attempt.acquired) {
        if (reportedToken !== undefined) {
          report(`✔  Acquired the checks lock after waiting ${formatWait(waited)}.`);
        }
        resolve();
        return;
      }

      const { holder } = attempt;
      if (waited >= timeoutMs) {
        reject(
          new ChecksLockTimeoutError(
            `Gave up after waiting ${formatWait(waited)} for the checks lock, held by ` +
              `${describeHolder(holder, now)}. No check ran; run the command again once ` +
              `that run finishes. ${describeManualRelease(holder, lockPath)}`,
          ),
        );
        return;
      }
      if (holder.token !== reportedToken) {
        reportedToken = holder.token;
        report(
          `⏳  Waiting for the checks lock, held by ${describeHolder(holder, now)}. ` +
            `Waiting up to ${formatWait(timeoutMs)}.`,
        );
      }
      setTimeout(poll, Math.min(pollMs, timeoutMs - waited));
    };
    poll();
  });
}

/** Options for {@link ChecksLockLease.spawn}: stdin is ignored, and stdout and stderr share `stdio`. */
export type ChecksLockSpawnOptions<Stdio extends 'pipe' | 'inherit'> = Omit<
  SpawnOptions,
  'stdio' | 'detached'
> & { readonly stdio: Stdio };

/** A held checks lock: the environment for child processes, and how to start them. */
export interface ChecksLockLease {
  /** Entries that let check scripts started as children run under this lock. */
  readonly env: Record<string, string>;
  /**
   * Starts a child with {@link ChecksLockLease.env} added to its environment.
   * Under a lock, the child runs in its own process group, which the lock file
   * records. A termination signal to this process is forwarded to the group,
   * and the group receives SIGTERM when this process exits or the lease ends.
   */
  spawn(
    command: string,
    args: readonly string[],
    options: ChecksLockSpawnOptions<'pipe'>,
  ): ChildProcessByStdio<null, Readable, Readable>;
  spawn(
    command: string,
    args: readonly string[],
    options: ChecksLockSpawnOptions<'inherit'>,
  ): ChildProcessByStdio<null, null, null>;
}

/** A lease and how to give it back. */
type ChecksLockHandle = {
  readonly lease: ChecksLockLease;
  /** Sends SIGTERM to this process's process groups, and removes the handlers that would. */
  readonly release: () => void;
};

const RELEASE_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

/** The lock a lease runs under: the file, the token, and whether this process acquired it. */
type HeldLock = { readonly lockPath: string; readonly token: string; readonly owned: boolean };

/**
 * Creates the lease for `lock`, or a lease that starts children without
 * process groups when `lock` is `null` because there is no lock to hold.
 *
 * An owned lock is removed when this process exits, when the lease is
 * released, or on a termination signal, unless a process in one of the
 * recorded process groups is still alive. A lock left in place is removed by
 * the next run that finds the owner and its groups exited.
 */
function createHandle(lock: HeldLock | null): ChecksLockHandle {
  const groups: number[] = [];
  const env: Record<string, string> = lock === null ? {} : { [CHECKS_LOCK_ENV]: lock.token };

  function spawnUnderLock(
    command: string,
    args: readonly string[],
    options: ChecksLockSpawnOptions<'pipe'>,
  ): ChildProcessByStdio<null, Readable, Readable>;
  function spawnUnderLock(
    command: string,
    args: readonly string[],
    options: ChecksLockSpawnOptions<'inherit'>,
  ): ChildProcessByStdio<null, null, null>;
  function spawnUnderLock(
    command: string,
    args: readonly string[],
    options: ChecksLockSpawnOptions<'pipe' | 'inherit'>,
  ): ChildProcess {
    const child = spawn(command, args, {
      ...options,
      stdio: ['ignore', options.stdio, options.stdio],
      detached: lock !== null,
      env: { ...(options.env ?? process.env), ...env },
    });
    if (lock !== null && child.pid !== undefined) {
      groups.push(child.pid);
      addChecksLockProcessGroup(lock.lockPath, lock.token, child.pid);
    }
    return child;
  }

  if (lock === null) {
    return { lease: { env, spawn: spawnUnderLock }, release: () => {} };
  }

  const stop = (signal: NodeJS.Signals) => {
    for (const group of groups) {
      try {
        process.kill(-group, signal);
      } catch {
        // The group has exited.
      }
    }
    if (lock.owned) {
      releaseIdleChecksLock(lock.lockPath, lock.token);
    }
  };
  const stopGroups = () => stop('SIGTERM');
  process.once('exit', stopGroups);
  const signalHandlers = RELEASE_SIGNALS.map((signal) => {
    const handler = () => {
      stop(signal);
      // The listener is gone, so the re-raised signal terminates the process as
      // it would have without one.
      process.kill(process.pid, signal);
    };
    process.once(signal, handler);
    return [signal, handler] as const;
  });
  return {
    lease: { env, spawn: spawnUnderLock },
    release: () => {
      stopGroups();
      process.off('exit', stopGroups);
      for (const [signal, handler] of signalHandlers) {
        process.off(signal, handler);
      }
    },
  };
}

/**
 * Waits for the lock at `lockPath` and takes it for `command`. A process whose
 * parent holds the lock gets a lease under the parent's token that leaves the
 * lock file in place. On timeout it prints why and exits with status 1.
 */
async function acquireChecksLock(lockPath: string, command: string): Promise<ChecksLockHandle> {
  const inherited = process.env[CHECKS_LOCK_ENV];
  if (inherited !== undefined) {
    const owner = readChecksLockOwner(lockPath);
    if (owner !== null && owner !== 'corrupt' && owner.token === inherited) {
      return createHandle({ lockPath, token: inherited, owned: false });
    }
  }

  const owner: ChecksLockOwner = {
    token: randomUUID(),
    pid: process.pid,
    command,
    worktree: rootDir,
    started_at: new Date().toISOString(),
    process_groups: [],
  };
  try {
    await waitForChecksLock({
      lockPath,
      owner,
      timeoutMs: CHECKS_LOCK_TIMEOUT_MS,
      pollMs: CHECKS_LOCK_POLL_MS,
      isHeld: isChecksLockHeld,
      report: (line) => process.stdout.write(`${line}\n`),
    });
  } catch (error) {
    if (ChecksLockTimeoutError.is(error)) {
      process.stderr.write(`✘  ${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }
  return createHandle({ lockPath, token: owner.token, owned: true });
}

/** The lock file under the git common dir, or `undefined` when git cannot name that dir. */
function checksLockPath(): string | undefined {
  const commonDir = gitCommonDir();
  if (commonDir === undefined) {
    process.stderr.write(
      '⚠  Could not resolve the git common dir; running without the checks lock.\n',
    );
    return undefined;
  }
  return path.join(commonDir, CHECKS_LOCK_FILE);
}

/**
 * Takes the checks lock for the rest of this process's life, waiting up to
 * {@link CHECKS_LOCK_TIMEOUT_MS} for another run to finish. On timeout it
 * prints why and exits with status 1. The check commands (`pnpm all`,
 * `pnpm test:run`, `pnpm test:integration`, `pnpm pre-push`) use it; other
 * scripts use {@link withChecksLock}.
 *
 * Returns the lease that starts child processes under this lock. A process
 * whose parent holds the lock returns at once. When the git common dir cannot
 * be resolved the run proceeds without a lock.
 */
export async function holdChecksLock(command: string): Promise<ChecksLockLease> {
  const lockPath = checksLockPath();
  return lockPath === undefined
    ? createHandle(null).lease
    : (await acquireChecksLock(lockPath, command)).lease;
}

/**
 * Runs `work` under the lock at `lockPath` and releases the lock when `work`
 * settles. Process groups that `work` started and left running receive SIGTERM
 * then, and keep the lock held until they exit.
 */
export async function withChecksLockAt<T>(
  lockPath: string,
  label: string,
  work: (lease: ChecksLockLease) => T | Promise<T>,
): Promise<T> {
  const handle = await acquireChecksLock(lockPath, label);
  try {
    return await work(handle.lease);
  } finally {
    handle.release();
  }
}

/**
 * Runs `work` under the checks lock, labelled `label` for waiting runs, and
 * releases the lock when `work` settles.
 *
 * Scripts that need an idle machine, such as benchmarks, should wrap each
 * measurement so check runs from other worktrees can run between measurements.
 */
export async function withChecksLock<T>(
  label: string,
  work: (lease: ChecksLockLease) => T | Promise<T>,
): Promise<T> {
  const lockPath = checksLockPath();
  return lockPath === undefined
    ? work(createHandle(null).lease)
    : withChecksLockAt(lockPath, label, work);
}
