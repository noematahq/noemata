import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  formatWait,
  isChecksLockHeld,
  readChecksLockOwner,
  releaseChecksLock,
  tryAcquireChecksLock,
  waitForChecksLock,
  withChecksLockAt,
  type ChecksLockOwner,
} from './checks_lock.mts';
import { ChecksLockTimeoutError } from './checks_lock_errors.mts';

const STARTED_AT = new Date().toISOString();

function owner(token: string, pid = 1000): ChecksLockOwner {
  return {
    token,
    pid,
    command: 'pnpm pre-push',
    worktree: `/worktrees/${token}`,
    started_at: STARTED_AT,
    process_groups: [],
  };
}

/** A child that idles until it is signalled. */
const IDLE = ['-e', 'setInterval(() => {}, 1000)'];

/** The pid of a process that has exited. */
async function exitedPid(): Promise<number> {
  const child = spawn(process.execPath, ['-e', '']);
  await once(child, 'exit');
  return child.pid!;
}

/** Resolves once `pid` no longer exists. */
async function waitForExit(pid: number): Promise<void> {
  for (;;) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const children: ChildProcess[] = [];

const alive = () => true;
const dead = () => false;

let dir: string;
let lockPath: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'checks-lock-'));
  lockPath = path.join(dir, 'noemata-checks.lock');
});

afterEach(() => {
  for (const child of children.splice(0)) {
    child.kill('SIGKILL');
  }
  rmSync(dir, { recursive: true, force: true });
});

/** The lock holder's token and the directory's files, which shows leftover staging files. */
function lockState(): { holder: string | null; files: string[] } {
  const holder = readChecksLockOwner(lockPath);
  return {
    holder: holder === null || holder === 'corrupt' ? holder : holder.token,
    files: readdirSync(dir).sort(),
  };
}

describe('tryAcquireChecksLock', () => {
  it('takes a free lock', () => {
    expect(tryAcquireChecksLock(lockPath, owner('a'), alive)).toEqual({ acquired: true });
    expect(lockState()).toEqual({ holder: 'a', files: ['noemata-checks.lock'] });
  });

  it('reports the holder of a lock held by a live process', () => {
    tryAcquireChecksLock(lockPath, owner('a'), alive);
    expect(tryAcquireChecksLock(lockPath, owner('b'), alive)).toEqual({
      acquired: false,
      holder: owner('a'),
    });
    expect(lockState()).toEqual({ holder: 'a', files: ['noemata-checks.lock'] });
  });

  it('replaces a lock whose owner process has exited', () => {
    tryAcquireChecksLock(lockPath, owner('a'), alive);
    expect(tryAcquireChecksLock(lockPath, owner('b'), dead)).toEqual({ acquired: true });
    expect(lockState()).toEqual({ holder: 'b', files: ['noemata-checks.lock'] });
  });

  it('replaces a lock file that is not an owner record', () => {
    writeFileSync(lockPath, 'not json');
    expect(tryAcquireChecksLock(lockPath, owner('b'), alive)).toEqual({ acquired: true });
    expect(lockState()).toEqual({ holder: 'b', files: ['noemata-checks.lock'] });
  });
});

describe('readChecksLockOwner', () => {
  it('reads a record without process groups, as older checkouts write it', () => {
    const { process_groups: _, ...legacy } = owner('a');
    writeFileSync(lockPath, JSON.stringify(legacy));
    expect(readChecksLockOwner(lockPath)).toEqual(owner('a'));
  });

  it('treats a record whose ids address several processes as corrupt', () => {
    writeFileSync(lockPath, JSON.stringify({ ...owner('a'), process_groups: [1] }));
    expect(readChecksLockOwner(lockPath)).toBe('corrupt');
  });
});

describe('isChecksLockHeld', () => {
  it('holds the lock while a recorded process group outlives the owner', async () => {
    const child = spawn(process.execPath, IDLE, { detached: true, stdio: 'ignore' });
    children.push(child);
    const holder = { ...owner('a', await exitedPid()), process_groups: [child.pid!] };

    const whileRunning = isChecksLockHeld(holder);
    process.kill(-child.pid!, 'SIGTERM');
    await waitForExit(child.pid!);
    expect({ whileRunning, afterExit: isChecksLockHeld(holder) }).toEqual({
      whileRunning: true,
      afterExit: false,
    });
  });
});

describe('releaseChecksLock', () => {
  it('removes its own lock', () => {
    tryAcquireChecksLock(lockPath, owner('a'), alive);
    releaseChecksLock(lockPath, 'a');
    expect(lockState()).toEqual({ holder: null, files: [] });
  });

  it("leaves another run's lock in place", () => {
    tryAcquireChecksLock(lockPath, owner('a'), alive);
    releaseChecksLock(lockPath, 'b');
    expect(lockState()).toEqual({ holder: 'a', files: ['noemata-checks.lock'] });
  });
});

describe('waitForChecksLock', () => {
  it('acquires once the holder releases, reporting the wait', async () => {
    tryAcquireChecksLock(lockPath, owner('a', 4242), alive);
    setTimeout(() => releaseChecksLock(lockPath, 'a'), 30);

    const lines: string[] = [];
    await waitForChecksLock({
      lockPath,
      owner: owner('b'),
      timeoutMs: 10_000,
      pollMs: 5,
      isHeld: alive,
      report: (line) => lines.push(line),
    });

    expect(lockState()).toEqual({ holder: 'b', files: ['noemata-checks.lock'] });
    expect(lines.map((line) => line.replace(/\d+s/g, 'Ns'))).toEqual([
      '⏳  Waiting for the checks lock, held by `pnpm pre-push` in /worktrees/a (pid 4242, running Ns). Waiting up to Ns.',
      '✔  Acquired the checks lock after waiting Ns.',
    ]);
  });

  it('gives up after the timeout without touching the holder', async () => {
    tryAcquireChecksLock(lockPath, owner('a', 4242), alive);

    const wait = waitForChecksLock({
      lockPath,
      owner: owner('b'),
      timeoutMs: 50,
      pollMs: 5,
      isHeld: alive,
      report: () => {},
    });

    await expect(wait).rejects.toSatisfy(ChecksLockTimeoutError.is);
    await expect(wait).rejects.toThrow(/held by `pnpm pre-push` in \/worktrees\/a \(pid 4242/);
    expect(lockState()).toEqual({ holder: 'a', files: ['noemata-checks.lock'] });
  });
});

describe('withChecksLockAt', () => {
  it('holds the lock with its label while work runs, then releases it', async () => {
    const during = await withChecksLockAt(lockPath, 'benchmark run 1', () => {
      const holder = readChecksLockOwner(lockPath);
      return holder === null || holder === 'corrupt'
        ? holder
        : { command: holder.command, pid: holder.pid };
    });
    expect({ during, after: lockState() }).toEqual({
      during: { command: 'benchmark run 1', pid: process.pid },
      after: { holder: null, files: [] },
    });
  });

  it('releases the lock when work throws, so the next measurement can take it', async () => {
    await expect(
      withChecksLockAt(lockPath, 'benchmark run 1', () => {
        throw new Error('measurement failed');
      }),
    ).rejects.toThrow('measurement failed');
    expect({
      afterThrow: lockState(),
      next: await withChecksLockAt(lockPath, 'benchmark run 2', () => 'measured'),
    }).toEqual({ afterThrow: { holder: null, files: [] }, next: 'measured' });
  });
});

describe('ChecksLockLease.spawn', () => {
  it('records the child process group and keeps the lock until the group exits', async () => {
    let child: ChildProcess | undefined;
    const recorded = await withChecksLockAt(lockPath, 'benchmark run 1', (lease) => {
      child = lease.spawn(process.execPath, IDLE, { stdio: 'pipe' });
      children.push(child);
      const holder = readChecksLockOwner(lockPath);
      return holder === null || holder === 'corrupt' ? holder : holder.process_groups;
    });
    const afterRelease = lockState().holder !== null;
    await waitForExit(child!.pid!);
    expect({ recorded, afterRelease, signal: child!.signalCode }).toEqual({
      recorded: [child!.pid],
      afterRelease: true,
      signal: 'SIGTERM',
    });
  });

  it('forwards a termination signal to the children of a killed holder', async () => {
    const script = path.join(dir, 'holder.mts');
    const module = pathToFileURL(path.join(import.meta.dirname, 'checks_lock.mts')).href;
    writeFileSync(
      script,
      [
        `import { withChecksLockAt } from ${JSON.stringify(module)};`,
        `await withChecksLockAt(${JSON.stringify(lockPath)}, 'holder', (lease) => {`,
        `  const child = lease.spawn(process.execPath, ${JSON.stringify(IDLE)}, { stdio: 'pipe' });`,
        `  process.stdout.write(String(child.pid));`,
        `  return new Promise(() => {});`,
        `});`,
      ].join('\n'),
    );
    const holder = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'inherit'] });
    children.push(holder);
    const [chunk] = (await once(holder.stdout, 'data')) as [Buffer];
    const grandchild = Number(chunk.toString());

    holder.kill('SIGTERM');
    await once(holder, 'exit');
    await waitForExit(grandchild);
    const left = readChecksLockOwner(lockPath);
    expect({
      holderSignal: holder.signalCode,
      held: left === null || left === 'corrupt' ? left : isChecksLockHeld(left),
    }).toEqual({ holderSignal: 'SIGTERM', held: false });
  });
});

describe('formatWait', () => {
  it('formats seconds and minutes', () => {
    expect([0, 41_400, 60_000, 185_000, 300_000].map(formatWait)).toEqual([
      '0s',
      '41s',
      '1m 00s',
      '3m 05s',
      '5m 00s',
    ]);
  });
});
