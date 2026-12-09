import { expect, it } from 'vitest';
import { acquireLocalCoordinationLock } from './local_coordination_lock.ts';

it('removes cancelled waiters and hands the connection slot to the next caller', async () => {
  const release = await acquireLocalCoordinationLock('queue-test', null);
  const controller = new AbortController();
  const cancelled = acquireLocalCoordinationLock('queue-test', controller.signal);
  const rejected = expect(cancelled).rejects.toThrow('Aborted');
  const next = acquireLocalCoordinationLock('queue-test', null);
  controller.abort();
  await rejected;
  release();
  (await next)();
  (await acquireLocalCoordinationLock('queue-test', null))();
});

it('allows independent directories to open connections', async () => {
  const releases = await Promise.all([
    acquireLocalCoordinationLock('queue-a', null),
    acquireLocalCoordinationLock('queue-b', null),
  ]);
  for (const release of releases) {
    release();
  }
});
