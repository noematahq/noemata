import { describe, expect, it } from 'vitest';
import { temporaryLocalCoordinator } from '@noemata/std/server/coordination/testing/temporary_local_coordinator.ts';
import {
  ResourceInstallLockedError,
  ResourceInstallLockLostError,
} from '../../shared/db/resources/resource_install_errors.ts';
import { coordinatorInstallLock } from '../../shared/db/resources/resource_install_lock.ts';

const signal = new AbortController().signal;

describe('coordinatorInstallLock', () => {
  it('refuses a second installation of the namespace while the lock is held, naming the holder', async () => {
    const coordinator = temporaryLocalCoordinator();
    const lock = (holder: string) =>
      coordinatorInstallLock({ coordinator, deployment: 'noemata', holder });
    const first = await lock('alice').acquire(signal);
    const refused = await lock('bob')
      .acquire(signal)
      .catch((error: unknown) => error);
    await first.release();
    const after = await lock('bob').acquire(signal);
    await after.release();
    expect({
      refused: ResourceInstallLockedError.is(refused) ? refused.message : refused,
      aborted: first.signal.aborted,
    }).toEqual({
      refused:
        'Another installation of the resources of "noemata" is running (alice). Try again once it has finished.',
      aborted: false,
    });
  });

  it('aborts the holder whose lock another installation took over after it expired', async () => {
    const coordinator = temporaryLocalCoordinator();
    const lock = (holder: string, ttlMs: number) =>
      coordinatorInstallLock({ coordinator, deployment: 'noemata', holder, ttlMs, renewMs: 150 });
    // Alice's lease expires before her first renewal, and Bob takes the lock over.
    const first = await lock('alice', 50).acquire(signal);
    await new Promise((resolve) => setTimeout(resolve, 80));
    const second = await lock('bob', 10_000).acquire(signal);
    await new Promise((resolve) => setTimeout(resolve, 150));
    await first.release();
    await second.release();
    expect({
      aborted: first.signal.aborted,
      lost: ResourceInstallLockLostError.is(first.signal.reason),
    }).toEqual({ aborted: true, lost: true });
  });
});
