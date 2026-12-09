import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { LocalCoordinator } from './local_coordinator.ts';

it('shares leases, renewals and fencing sequences across coordinator instances', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'local-leases-'));
  const first = new LocalCoordinator({ directory });
  const second = new LocalCoordinator({ directory });
  const options = { ttlMs: 60000, signal: null };
  try {
    const acquired = await first.lease('resources/demo', 'alice', options);
    const refused = await second.lease('resources/demo', 'bob', options);
    const renewed = await second.lease('resources/demo', 'alice', options);
    await second.release('resources/demo', 'alice', null);
    const takeover = await first.lease('resources/demo', 'bob', options);
    await first.release('resources/demo', 'alice', null);
    const staleRelease = await second.lease('resources/demo', 'carol', options);
    expect({ acquired, refused, renewed, takeover, staleRelease }).toEqual({
      acquired: { held: { seq: 1 } },
      refused: { lost: { holder: 'alice' } },
      renewed: { held: { seq: 1 } },
      takeover: { held: { seq: 2 } },
      staleRelease: { lost: { holder: 'bob' } },
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('retains a crashed process lease until expiry and increments its fencing sequence', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'local-lease-crash-'));
  const process = fork(
    new URL('./testing/local_coordinator_process.ts', import.meta.url),
    [directory, 'lease'],
    {
      execArgv: ['--experimental-strip-types', '--disable-warning=ExperimentalWarning'],
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    },
  );
  try {
    await once(process, 'message');
    const result = once(process, 'message');
    process.send('go');
    const [held] = await result;
    expect(held).toEqual({ held: { seq: 1 } });
    const exited = once(process, 'exit');
    process.kill('SIGKILL');
    await exited;
    const coordinator = new LocalCoordinator({ directory });
    const options = { ttlMs: 60000, signal: null };
    const beforeExpiry = await coordinator.lease('resources/demo', 'next', options);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 60001);
    const afterExpiry = await coordinator.lease('resources/demo', 'next', options);
    expect({ beforeExpiry, afterExpiry }).toEqual({
      beforeExpiry: { lost: { holder: 'crashed' } },
      afterExpiry: { held: { seq: 2 } },
    });
  } finally {
    vi.useRealTimers();
    if (process.exitCode === null && process.signalCode === null) {
      const exited = once(process, 'exit');
      process.kill('SIGKILL');
      await exited;
    }
    await rm(directory, { recursive: true, force: true });
  }
});
