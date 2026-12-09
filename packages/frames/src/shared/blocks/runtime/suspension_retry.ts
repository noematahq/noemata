import {
  asapScheduler,
  from,
  map,
  observeOn,
  take,
  type Observable,
  type Subscription,
} from 'rxjs';
import type { BlockSuspendSignal } from './engine_errors.ts';

/** Result of {@link SuspensionRetry.schedule}. */
export type SuspensionRetryOutcome =
  /** The retry runs after the signal's retry source emits. */
  | 'scheduled'
  /** The signal matches the previous retry's signal, so another retry would make no progress. */
  | 'stalled'
  /** The signal has neither a promise nor a `retry$`, so nothing can start a retry. */
  | 'unretryable';

/**
 * Retries work that throws a `BlockSuspendSignal` outside a render cycle.
 *
 * - {@link schedule} retries when the signal's promise settles or, if there is
 *   no promise, when `retry$` first emits. Scheduling another retry or calling
 *   {@link cancel} unsubscribes the previous wait.
 * - If the retry throws the same signal, {@link schedule} returns `stalled`
 *   until {@link progressed} or {@link cancel} clears that signal.
 * - The retry runs in a later microtask, after the `subscribe` call that
 *   delivered the suspension returns.
 */
export class SuspensionRetry {
  /** The scheduled wait; `null` when no retry is scheduled. */
  private wait: Subscription | null = null;
  /** The suspension the latest retry waited for, until the work makes progress. */
  private retried: BlockSuspendSignal | null = null;

  schedule(signal: BlockSuspendSignal, retry: () => void): SuspensionRetryOutcome {
    if (signal === this.retried) {
      return 'stalled';
    }
    this.wait?.unsubscribe();
    this.wait = null;
    const settled$ = suspensionSettled$(signal);
    if (settled$ === null) {
      return 'unretryable';
    }
    this.wait = settled$.subscribe(() => {
      this.wait = null;
      this.retried = signal;
      retry();
    });
    return 'scheduled';
  }

  /** Clears the stalled signal after retried work produces a value. */
  progressed(): void {
    this.retried = null;
  }

  /** Drops the scheduled retry and forgets the retried suspension. */
  cancel(): void {
    this.wait?.unsubscribe();
    this.wait = null;
    this.retried = null;
  }
}

/**
 * Emits once in a later microtask when `signal.promise` settles or, if there
 * is no promise, when `signal.retry$` first emits. An existing `retry$` value
 * also triggers the emission. Promise rejection does not fail this observable.
 * Returns `null` when the signal has no retry source.
 */
export function suspensionSettled$(signal: BlockSuspendSignal): Observable<void> | null {
  if (signal.promise !== null) {
    return from(signal.promise.then(ignore, ignore));
  }
  return signal.retry$?.pipe(take(1), map(ignore), observeOn(asapScheduler)) ?? null;
}

function ignore(): void {}
