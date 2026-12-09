import type { Observable, Subscription } from 'rxjs';
import type { AsyncValue } from '../async_value.ts';
import { pending, rejected, resolved } from '../async_value.ts';
import { BlockSuspendSignal } from '../engine_errors.ts';
import { SuspensionStalledError } from '../suspension_errors.ts';
import { SuspensionRetry } from '../suspension_retry.ts';
import type { BlockRuntimeZone } from '../zone/zone.ts';
import { getCurrentHooks } from './hooks_context.ts';

/**
 * The subscription a `useObservable` slot keeps across cycles, and the latest
 * value it delivered. It is its own observer, so a subscription allocates no
 * observer object.
 */
class ObservedSource<T> {
  value: AsyncValue<T> = pending();
  private source: Observable<T> | null = null;
  private subscription: Subscription | null = null;
  /**
   * Counts source changes and disposals. A subscription made during a source
   * change or disposal is not stored.
   */
  private generation = 0;
  /** Subscribes a suspended source again once its suspension settles. */
  private readonly retry = new SuspensionRetry();
  private readonly zone: BlockRuntimeZone;

  constructor(zone: BlockRuntimeZone) {
    this.zone = zone;
  }

  /** Subscribes `source$` when it differs from the observed source. */
  observe(source$: Observable<T>): void {
    if (this.source === source$) {
      return;
    }
    this.subscription?.unsubscribe();
    this.retry.cancel();
    this.generation++;
    this.source = source$;
    this.value = pending();
    this.subscribe(source$);
  }

  next(value: T): void {
    this.retry.progressed();
    this.update(resolved(value));
  }

  error(error: unknown): void {
    if (!BlockSuspendSignal.is(error)) {
      this.update(rejected(error));
      return;
    }
    this.update(pending());
    const source = this.source;
    if (source === null) {
      return;
    }
    if (this.retry.schedule(error, () => this.subscribe(source)) === 'stalled') {
      this.update(rejected(new SuspensionStalledError()));
    }
  }

  dispose(): void {
    this.subscription?.unsubscribe();
    this.subscription = null;
    this.retry.cancel();
    this.source = null;
    this.generation++;
  }

  private subscribe(source$: Observable<T>): void {
    const generation = this.generation;
    this.subscription = null;
    const subscription = source$.subscribe(this);
    // A source that was replaced or disposed during the subscribe call is not
    // stored.
    if (this.generation === generation) {
      this.subscription = subscription;
    } else {
      subscription.unsubscribe();
    }
  }

  private update(value: AsyncValue<T>): void {
    this.value = value;
    this.zone.invalidate();
  }
}

/**
 * Subscribes to an Observable and returns an `AsyncValue<T>`.
 *
 * - **pending** — no emission yet
 * - **resolved** — latest emitted value
 * - **rejected** — Observable errored
 *
 * Synchronous emissions (BehaviorSubject, shareReplay) resolve before
 * the function returns; later emissions invalidate the zone.
 *
 * When `source$` identity changes, the previous source is unsubscribed and the
 * returned value drops to `pending` until the new source emits. Without this,
 * the prior source's resolved value would be returned for one cycle paired with
 * already-updated downstream state — surfacing as inconsistent
 * (value, schema) pairs in reducers that derive structure from props
 * and content from the observable.
 *
 * A source that keeps its identity retains its latest value until it emits
 * again. For example, a compiled expression instance can receive changed
 * input while its observable still holds the previous value. The new value
 * must arrive in the same cycle or under a blocking execution. Otherwise a
 * reducer can pair new props with the previous value.
 *
 * A `BlockSuspendSignal` returns the `AsyncValue` to `pending`. The source is
 * re-subscribed when the signal's promise settles or its `retry$` emits. If
 * the source throws the same signal again, the value becomes rejected with
 * `SuspensionStalledError`.
 */
export function useObservable<T>(source$: Observable<T>): AsyncValue<T> {
  const hooks = getCurrentHooks();
  const slot = hooks.getHook<ObservedSource<T>>('observable');
  let observed = slot.state;
  if (!observed) {
    const created = new ObservedSource<T>(hooks.zone);
    slot.state = created;
    const cleanup = (): void => created.dispose();
    slot.cleanup = cleanup;
    observed = created;
  }
  observed.observe(source$);
  return observed.value;
}
