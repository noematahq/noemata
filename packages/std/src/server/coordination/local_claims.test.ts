import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { LocalCoordinator } from './local_coordinator.ts';
import { withLocalCoordinationDB } from './local_coordination_db.ts';

async function stop(process: ChildProcess): Promise<void> {
  if (process.exitCode === null && process.signalCode === null) {
    const exited = once(process, 'exit');
    process.kill('SIGKILL');
    await exited;
  }
}

it('admits one occurrence across eight processes and preserves its claim after they exit', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'local-claim-race-'));
  const children = Array.from({ length: 8 }, () =>
    fork(new URL('./testing/local_coordinator_process.ts', import.meta.url), [directory, 'claim'], {
      execArgv: ['--experimental-strip-types', '--disable-warning=ExperimentalWarning'],
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    }),
  );
  try {
    await Promise.all(children.map((process) => once(process, 'message')));
    const replies = Promise.all(children.map((process) => once(process, 'message')));
    for (const process of children) {
      process.send('go');
    }
    const results = (await replies).map(([result]) => result);
    const winner = results.findIndex((result) => 'won' in result);
    expect(results.filter((result) => 'won' in result)).toHaveLength(1);
    const value = String(children[winner]!.pid);
    expect(results.filter((result) => 'lost' in result)).toEqual(
      Array.from({ length: 7 }, () => ({ lost: { current: value } })),
    );
    await Promise.all(children.map(stop));
    const coordinator = new LocalCoordinator({ directory });
    await coordinator.unclaim('occurrence', 'stale-owner', null);
    expect(Object.fromEntries(await coordinator.read(['occurrence'], null))).toEqual({
      occurrence: value,
    });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 60001);
    expect(await coordinator.claim('occurrence', 'next', { ttlMs: 60000, signal: null })).toEqual({
      won: {},
    });
    await coordinator.unclaim('occurrence', value, null);
    expect(Object.fromEntries(await coordinator.read(['occurrence'], null))).toEqual({
      occurrence: 'next',
    });
  } finally {
    vi.useRealTimers();
    await Promise.all(children.map(stop));
    await rm(directory, { recursive: true, force: true });
  }
});

it('cancels queued claims without writing them after the transaction ends', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'local-claim-cancel-'));
  const coordinator = new LocalCoordinator({ directory });
  try {
    await withLocalCoordinationDB(directory, null, async () => {
      await expect(
        coordinator.claim('cancelled', 'owner', {
          ttlMs: 60000,
          signal: AbortSignal.timeout(30),
        }),
      ).rejects.toThrow();
    });
    expect(Object.fromEntries(await coordinator.read(['cancelled'], null))).toEqual({});
    expect(await coordinator.claim('cancelled', 'next', { ttlMs: 60000, signal: null })).toEqual({
      won: {},
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('reclaims expired rows and disk pages while preserving live entries and durable values', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'local-sweep-'));
  const coordinator = new LocalCoordinator({ directory });
  const databaseFile = join(directory, '.locks/coordination.sqlite');
  try {
    vi.useFakeTimers({ toFake: ['Date'] });
    const claims = Array.from({ length: 1000 }, (_, i) => ({
      key: `expired/${i}`,
      value: 'x'.repeat(1024),
    }));
    await coordinator.claimMany(claims, { ttlMs: 1000, signal: null });
    await coordinator.leaseMany(
      claims.map(({ key }) => key),
      'old',
      { ttlMs: 1000, signal: null },
    );
    await coordinator.claim('live', 'owner', { ttlMs: 60000, signal: null });
    await coordinator.lease('live', 'owner', { ttlMs: 60000, signal: null });
    await coordinator.compareAndSwap(
      [{ key: 'schedule.json', value: 'committed', expectedHash: null }],
      null,
    );
    const before = (await stat(databaseFile)).size;
    vi.setSystemTime(Date.now() + 1001);
    const removed = await coordinator.sweep(0, null);
    const restarted = new LocalCoordinator({ directory });
    expect({
      removed,
      claims: Object.fromEntries(await restarted.read(['live', 'expired/0'], null)),
      lease: await restarted.lease('live', 'rival', { ttlMs: 60000, signal: null }),
      values: Object.fromEntries(await restarted.listValues('', null)),
    }).toEqual({
      removed: 2000,
      claims: { live: 'owner' },
      lease: { lost: { holder: 'owner' } },
      values: { 'schedule.json': 'committed' },
    });
    expect((await stat(databaseFile)).size).toBeLessThan(before / 2);
  } finally {
    vi.useRealTimers();
    await rm(directory, { recursive: true, force: true });
  }
});
