import { fork, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { LocalCoordinator } from './local_coordinator.ts';

function child(directory: string, mode: string, expectedHash?: string): ChildProcess {
  return fork(
    new URL('./testing/local_coordinator_process.ts', import.meta.url),
    [directory, mode, ...(expectedHash === undefined ? [] : [expectedHash])],
    {
      execArgv: ['--experimental-strip-types', '--disable-warning=ExperimentalWarning'],
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    },
  );
}

async function stop(process: ChildProcess): Promise<void> {
  if (process.exitCode !== null || process.signalCode !== null) {
    return;
  }
  const exited = once(process, 'exit');
  process.kill('SIGKILL');
  await exited;
}

it('confirms exactly one competing head replacement across eight processes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'local-value-race-'));
  const key = '.shared/deployment/head.json';
  const coordinator = new LocalCoordinator({ directory });
  await coordinator.compareAndSwap([{ key, value: 'base', expectedHash: null }], null);
  const expectedHash = createHash('sha256').update('base').digest('hex');
  const children = Array.from({ length: 8 }, () => child(directory, 'swap', expectedHash));
  try {
    await Promise.all(children.map((process) => once(process, 'message')));
    const results = Promise.all(children.map((process) => once(process, 'message')));
    for (const process of children) {
      process.send('go');
    }
    const replies = await results;
    const winners = replies.flatMap(([won], index) =>
      won === true ? [String(children[index]!.pid)] : [],
    );
    expect(winners).toEqual([(await coordinator.readValues([key], null)).get(key)]);
  } finally {
    await Promise.all(children.map(stop));
    await rm(directory, { recursive: true, force: true });
  }
});

it('cancels a lock waiter and releases the lock when its owning process crashes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'local-value-crash-'));
  const holder = child(directory, 'hold');
  const coordinator = new LocalCoordinator({ directory });
  const writes = [{ key: 'value', value: 'landed', expectedHash: null }];
  try {
    await once(holder, 'message');
    const locked = once(holder, 'message');
    holder.send('go');
    expect((await locked)[0]).toBe('locked');
    await expect(coordinator.compareAndSwap(writes, AbortSignal.timeout(50))).rejects.toThrow();
    await stop(holder);
    expect(Object.fromEntries(await coordinator.readValues(['value'], null))).toEqual({});
    expect([...(await coordinator.compareAndSwap(writes, null))]).toEqual(['value']);
    expect(Object.fromEntries(await coordinator.listValues('', null))).toEqual({ value: 'landed' });
  } finally {
    await stop(holder);
    await rm(directory, { recursive: true, force: true });
  }
});
