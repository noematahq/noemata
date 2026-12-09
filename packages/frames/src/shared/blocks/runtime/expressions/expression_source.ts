import { distinctUntilChanged, Observable } from 'rxjs';
import type { Subscriber, Subscription, TeardownLogic } from 'rxjs';
import { CompletedWithoutValueError } from './expression_source_errors.ts';
import type { Settlement } from './update_batch.ts';

/** A value, or a promise of it when an input is not available synchronously. */
export type MaybePromise<T> = T | PromiseLike<T>;

/**
 * A value that consumers read either as a stream or once.
 *
 * - `output$` emits the value and its later changes.
 * - `evaluate()` returns the value `output$` would emit first, and throws or
 *   rejects with the error `output$` would deliver first. It returns
 *   synchronously when every input is available synchronously, and a promise
 *   otherwise. Repeated calls return the same result until the input changes.
 * - `evaluate()` fails with {@link CompletedWithoutValueError} when the source
 *   of the value completes without emitting, even if `output$` remains open,
 *   as it does for a `SwitchedOutput`.
 *
 * Expression instances, slots, context value streams, and stages implement it.
 */
export interface ExpressionSource<T> {
  readonly output$: Observable<T>;
  evaluate(): MaybePromise<T>;
}

/** What a stage or a host reads: an {@link ExpressionSource} or a plain observable. */
export type SourceInput<T> = ExpressionSource<T> | Observable<T>;

/** The value type of a {@link SourceInput}. */
export type SourceValue<S> = S extends SourceInput<infer T> ? T : never;

/** Whether `input` implements {@link ExpressionSource}. */
export function isExpressionSource<T>(input: SourceInput<T>): input is ExpressionSource<T> {
  return typeof (input as Partial<ExpressionSource<T>>).evaluate === 'function';
}

/** Whether `value` is a promise or another thenable. */
export function isPromiseLike<T>(
  value: T | PromiseLike<unknown>,
): value is Extract<T | PromiseLike<unknown>, PromiseLike<unknown>> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as PromiseLike<unknown>).then === 'function'
  );
}

/** The stream of `input`. */
export function sourceStream<T>(input: SourceInput<T>): Observable<T> {
  return input instanceof Observable ? input : input.output$;
}

/**
 * Reads `input` once: with `evaluate()` when it is an {@link ExpressionSource},
 * and otherwise with {@link firstValue}, which adds the subscription to `hold`.
 */
export function evaluateSource<T>(
  input: SourceInput<T>,
  hold: Subscription | null,
): MaybePromise<T> {
  return isExpressionSource(input) ? input.evaluate() : firstValue(input, hold);
}

/**
 * The first value of `source$`, or the error it delivers before one. A
 * `source$` that completes without a value fails the read with
 * {@link CompletedWithoutValueError}.
 *
 * Returns synchronously when `source$` emits, fails, or completes during
 * `subscribe`. The subscription stays open after the first value, so work the
 * source started runs to its end. It ends when `source$` completes or fails,
 * or when `hold` is unsubscribed. With a `null` hold, the source must complete
 * when its owner is disposed.
 */
function firstValue<T>(source$: Observable<T>, hold: Subscription | null): MaybePromise<T> {
  return FirstValue.subscribe(source$, hold).result();
}

/**
 * The first value of one subscription to an observable, as {@link firstValue}
 * reads it. {@link result} returns the same value, error, or promise on every
 * call, so a caller can keep the instance instead of subscribing again.
 */
export class FirstValue<T> {
  private state: 'waiting' | 'value' | 'error' = 'waiting';
  private value: unknown = undefined;
  private promise: Promise<T> | null = null;
  private resolve: ((value: T) => void) | null = null;
  private reject: ((error: unknown) => void) | null = null;

  /** Subscribes `source$`, adding the subscription to `hold` while it is open. */
  static subscribe<T>(source$: Observable<T>, hold: Subscription | null): FirstValue<T> {
    const first = new FirstValue<T>();
    const subscription = source$.subscribe(first);
    if (hold !== null && !subscription.closed) {
      hold.add(subscription);
    }
    return first;
  }

  next(value: T): void {
    if (this.state !== 'waiting') {
      return;
    }
    this.state = 'value';
    this.value = value;
    this.resolve?.(value);
  }

  error(error: unknown): void {
    if (this.state !== 'waiting') {
      return;
    }
    this.state = 'error';
    this.value = error;
    this.reject?.(error);
  }

  /** Fails with {@link CompletedWithoutValueError} when no value arrived before. */
  complete(): void {
    if (this.state === 'waiting') {
      this.error(new CompletedWithoutValueError());
    }
  }

  /** Settles with `result` when no value or error arrived before. */
  adopt(result: MaybePromise<T>): void {
    if (isPromiseLike(result)) {
      (result as PromiseLike<T>).then(
        (value) => this.next(value),
        (error: unknown) => this.error(error),
      );
    } else {
      this.next(result);
    }
  }

  /**
   * The first value, the error the source failed with, or a promise of either.
   *
   * @throws CompletedWithoutValueError when the source completed without a value.
   */
  result(): MaybePromise<T> {
    if (this.promise !== null) {
      return this.promise;
    }
    if (this.state === 'value') {
      return this.value as T;
    }
    if (this.state === 'error') {
      throw this.value;
    }
    this.promise = new Promise<T>((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
    });
    return this.promise;
  }
}

/**
 * An observable that is also an {@link ExpressionSource}; its `output$` is
 * itself.
 */
export abstract class SourceStream<T> extends Observable<T> implements ExpressionSource<T> {
  get output$(): Observable<T> {
    return this;
  }

  abstract evaluate(): MaybePromise<T>;

  /**
   * Settles the computations of this stream that an `UpdateBatch` holds,
   * after settling the stream's sources. A stream without sources does
   * nothing.
   */
  settleHeld(_settlement: Settlement): void {}
}

/** A {@link SourceStream} of one value, which emits it and completes. */
class ConstantSource<T> extends SourceStream<T> {
  private readonly value: T;

  constructor(value: T) {
    super(subscribeToConstant);
    this.value = value;
  }

  evaluate(): T {
    return this.value;
  }

  emit(subscriber: Subscriber<T>): void {
    subscriber.next(this.value);
    subscriber.complete();
  }
}

function subscribeToConstant<T>(this: Observable<T>, subscriber: Subscriber<T>): TeardownLogic {
  (this as ConstantSource<T>).emit(subscriber);
}

/** A source that emits `value` and completes, as `of(value)` does. */
export function constantSource<T>(value: T): SourceStream<T> {
  return new ConstantSource(value);
}

/**
 * A source that calls `factory` on each subscription and on the first
 * `evaluate()`, as rxjs `defer` does. `evaluate()` keeps the result of that
 * first call. With `distinct`, the stream drops values equal (`===`) to the
 * previous one; the first value is unchanged.
 *
 * `factory` must return {@link ExpressionSource}s, or observables that
 * complete when their owner is disposed: the one-shot read holds no
 * subscription of its own.
 */
export function deferSource<T>(
  factory: () => SourceInput<T>,
  options?: { distinct: boolean },
): SourceStream<T> {
  return new DeferredSource(factory, options?.distinct ?? false);
}

/** Marks a source that has not been evaluated. */
const UNSET: unique symbol = Symbol('unset');

class DeferredSource<T> extends SourceStream<T> {
  private readonly factory: () => SourceInput<T>;
  private readonly distinct: boolean;
  private evaluated: SourceInput<T> | typeof UNSET = UNSET;
  /** The first value of a factory result that is not an {@link ExpressionSource}. */
  private first: FirstValue<T> | null = null;
  /** The factory result of the latest subscription; `null` before the first. */
  private connected: Observable<T> | null = null;

  constructor(factory: () => SourceInput<T>, distinct: boolean) {
    super(subscribeToDeferred);
    this.factory = factory;
    this.distinct = distinct;
  }

  connect(subscriber: Subscriber<T>): TeardownLogic {
    const source$ = sourceStream(this.factory());
    this.connected = source$;
    return (this.distinct ? source$.pipe(distinctUntilChanged()) : source$).subscribe(subscriber);
  }

  override settleHeld(settlement: Settlement): void {
    if (this.connected instanceof SourceStream) {
      this.connected.settleHeld(settlement);
    }
  }

  evaluate(): MaybePromise<T> {
    if (this.evaluated === UNSET) {
      this.evaluated = this.factory();
    }
    const evaluated = this.evaluated;
    if (isExpressionSource(evaluated)) {
      return evaluated.evaluate();
    }
    this.first ??= FirstValue.subscribe(evaluated, null);
    return this.first.result();
  }
}

function subscribeToDeferred<T>(this: Observable<T>, subscriber: Subscriber<T>): TeardownLogic {
  return (this as DeferredSource<T>).connect(subscriber);
}
