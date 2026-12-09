import type { Coordinator } from '@noemata/std/coordination/coordinator.ts';
import {
  ResourceInstallLockedError,
  ResourceInstallLockLostError,
} from './resource_install_errors.ts';

/** Prevents concurrent resource installations for one deployment. */
export interface ResourceInstallLock {
  /**
   * Takes the lock, or throws {@link ResourceInstallLockedError} when another
   * installation holds it.
   */
  acquire(signal: AbortSignal): Promise<ResourceInstallTenure>;
}

/** A held installation lock. */
export interface ResourceInstallTenure {
  /** Aborts with {@link ResourceInstallLockLostError} when the lock is lost while held. */
  readonly signal: AbortSignal;
  /** Gives the lock back; later calls do nothing. */
  release(): Promise<void>;
}

export interface CoordinatorInstallLockOptions {
  coordinator: Coordinator;
  /** Deployment whose resources are being installed. */
  deployment: string;
  /** Who holds the lock, shown to an installation that finds it taken. */
  holder: string;
  /** How long the lock holds without renewal. */
  ttlMs?: number;
  /** How often the lock is renewed while held; less than `ttlMs`. */
  renewMs?: number;
}

const DEFAULT_TTL_MS = 60_000;
const DEFAULT_RENEW_MS = 20_000;

/** Acquires a renewable coordinator lease named `resources/<deployment>`. */
export function coordinatorInstallLock(
  options: CoordinatorInstallLockOptions,
): ResourceInstallLock {
  const { coordinator, deployment, holder } = options;
  const key = `resources/${deployment}`;
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const renewMs = options.renewMs ?? DEFAULT_RENEW_MS;
  return {
    async acquire(signal) {
      const outcome = await coordinator.lease(key, holder, { ttlMs, signal });
      if ('lost' in outcome) {
        throw new ResourceInstallLockedError(deployment, outcome.lost.holder);
      }
      const lost = new AbortController();
      // Stop renewal before releasing the lease.
      const renewals = new AbortController();
      const loseLock = (cause?: unknown) => {
        if (!lost.signal.aborted && !renewals.signal.aborted) {
          lost.abort(
            new ResourceInstallLockLostError(
              deployment,
              cause === undefined ? undefined : { cause },
            ),
          );
        }
      };
      const timer = setInterval(() => {
        coordinator.lease(key, holder, { ttlMs, signal: renewals.signal }).then(
          (renewed) => {
            if ('lost' in renewed) {
              loseLock();
            }
          },
          (error: unknown) => loseLock(error),
        );
      }, renewMs);
      return {
        signal: lost.signal,
        async release() {
          if (renewals.signal.aborted) {
            return;
          }
          renewals.abort();
          clearInterval(timer);
          await coordinator.release(key, holder, null);
        },
      };
    },
  };
}
