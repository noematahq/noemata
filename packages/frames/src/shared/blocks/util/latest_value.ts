import type { Observable, Observer, Subscription } from 'rxjs';
import { defer } from '@noemata/std/defer.ts';
import type { AsyncValue } from '../runtime/async_value.ts';
import { pending, rejected, resolved } from '../runtime/async_value.ts';
import { BlockSuspendSignal } from '../runtime/engine_errors.ts';
import { SuspensionStalledError } from '../runtime/suspension_errors.ts';
import { SuspensionRetry } from '../runtime/suspension_retry.ts';

/**
 * Stores the latest value of a source for an expression instance that reads
 * synchronously in `next`, matching `useAsyncValue(useObservable(source$))`.
 *
 * - {@link observe} subscribes a different source. It also resubscribes the
 *   same source after an ordinary failure. A stalled source keeps its failure
 *   until another source is observed because it repeats the same suspension.
 * - {@link read} returns the latest value, throws the source's error, or
 *   throws a `BlockSuspendSignal` whose promise settles when the source next
 *   emits or fails.
 * - A source `BlockSuspendSignal` returns the value to pending. The source is
 *   subscribed again when the signal's promise settles or its `retry$` emits.
 *   If the source throws the same signal again, the value becomes rejected with
 *   `SuspensionStalledError`.
 * - `onValue` receives each value after the first.
 */
export class LatestValue<T> implements Observer<T> {
  private value: AsyncValue<T> = pending();
  private source: Observable<T> | null = null;
  private subscription: Subscription | null = null;
  private hasValue = false;
  /** Resolves when the source next emits or fails; created by a pending {@link read}. */
  private settled: ReturnType<typeof defer<void>> | null = null;
  /** Counts source changes and disposals, so a subscription made during one is not stored. */
  private generation = 0;
  /** Subscribes a suspended source again once its suspension settles. */
  private readonly retry = new SuspensionRetry();
  private readonly onValue: ((value: T) => void) | null;

  constructor(onValue: ((value: T) => void) | null) {
    this.onValue = onValue;
  }

  observe(source$: Observable<T>): void {
    if (source$ === this.source && !this.resubscribes()) {
      return;
    }
    this.subscription?.unsubscribe();
    this.retry.cancel();
    this.generation++;
    this.source = source$;
    this.value = pending();
    this.hasValue = false;
    this.subscribe(source$);
  }

  /**
   * The latest value.
   *
   * @throws BlockSuspendSignal while no value has arrived.
   * @throws The source's error after the source failed.
   */
  read(): T {
    const value = this.value;
    if (value.state === 'resolved') {
      return value.value;
    }
    if (value.state === 'rejected') {
      throw value.error;
    }
    this.settled ??= defer<void>();
    throw new BlockSuspendSignal(this.settled.asPromise());
  }

  /** Whether the latest state is a value, so {@link read} does not throw. */
  get isResolved(): boolean {
    return this.value.state === 'resolved';
  }

  next(value: T): void {
    this.retry.progressed();
    const repeated = this.hasValue;
    this.hasValue = true;
    this.update(resolved(value));
    if (repeated) {
      this.onValue?.(value);
    }
  }

  error(error: unknown): void {
    if (!BlockSuspendSignal.is(error)) {
      this.update(rejected(error));
      return;
    }
    this.value = pending();
    const source = this.source;
    if (source === null) {
      return;
    }
    if (this.retry.schedule(error, () => this.subscribe(source)) === 'stalled') {
      this.update(rejected(new SuspensionStalledError()));
    }
  }

  complete(): void {}

  dispose(): void {
    this.subscription?.unsubscribe();
    this.subscription = null;
    this.retry.cancel();
    this.source = null;
    this.generation++;
    this.settle();
  }

  /** Whether {@link observe} should retry the same source after an ordinary failure. */
  private resubscribes(): boolean {
    const value = this.value;
    return value.state === 'rejected' && !SuspensionStalledError.is(value.error);
  }

  private subscribe(source$: Observable<T>): void {
    const generation = this.generation;
    this.subscription = null;
    const subscription = source$.subscribe(this);
    if (this.generation === generation && this.value.state !== 'rejected') {
      this.subscription = subscription;
    } else {
      subscription.unsubscribe();
    }
  }

  private update(value: AsyncValue<T>): void {
    this.value = value;
    this.settle();
  }

  private settle(): void {
    const settled = this.settled;
    this.settled = null;
    settled?.resolve();
  }
}
