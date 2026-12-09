import type {
  Observable,
  Observer,
  Subscriber,
  Subscription,
  TeardownLogic,
  Unsubscribable,
} from 'rxjs';
import {
  FirstValue,
  isExpressionSource,
  sourceStream,
  SourceStream,
  type ExpressionSource,
  type MaybePromise,
  type SourceInput,
} from './expression_source.ts';
import { CompletedWithoutValueError } from './expression_source_errors.ts';
import { settleSource, type Settlement } from './update_batch.ts';

/** Marks an unset evaluation, output value, or update value or error. */
const UNSET: unique symbol = Symbol('unset');

/**
 * A replayed stream of the latest source passed to {@link next}.
 *
 * `evaluate()` evaluates the current source when it is an
 * {@link ExpressionSource}, and otherwise subscribes the output until its
 * first value. It keeps the result until {@link next} switches the source. An
 * evaluation in progress keeps the source it started with, except that an
 * evaluation waiting for the first value of the output:
 *
 * - fails with {@link CompletedWithoutValueError} when the current source
 *   completes without a value;
 * - unsubscribes and evaluates the next source when that source is an
 *   {@link ExpressionSource}.
 *
 * - The current source is subscribed only while the output has subscribers,
 *   and its latest value is replayed to late subscribers.
 * - `next(other$)` unsubscribes the previous source and clears the replayed
 *   value. It subscribes `other$` when the output has subscribers.
 *   `next` with the current source is a no-op.
 * - A source that completes keeps its last value for replay and is not
 *   subscribed again. The output does not complete.
 * - A source error reaches the current subscribers. The next subscriber
 *   subscribes the source again.
 * - {@link complete} completes the output and every later subscriber.
 * - {@link update} delivers at most one value for the changes made while it
 *   runs (see there).
 *
 * Teardown triggered during a source emission is deferred by a microtask, and
 * a subscriber that attaches during the source's synchronous subscribe joins
 * that connection, as in `SharedReplay`.
 */
export class SwitchedOutput<T> extends SourceStream<T> implements UpdateOwner, UpdatePart {
  /**
   * The output whose updates this output joins, or `null` outside a slot's
   * ownership tree.
   */
  private readonly owner: UpdateOwner | null;
  private followed: SourceInput<T> | null = null;
  /** The stream of {@link followed}, read when it was passed to {@link next}. */
  private followed$: Observable<T> | null = null;
  private evaluation: MaybePromise<T> | typeof UNSET = UNSET;
  /** The attached subscribers; `null` before the first attach and after an error or completion. */
  private observers: Subscriber<T>[] | null = null;
  private hasValue = false;
  private latest: T | undefined;
  private completed = false;
  /** The subscription to {@link followed}, while one is live, being established, or completed. */
  private connection: SourceConnection<T> | null = null;
  /** The depth of source `next` deliveries in progress. */
  private emitting = 0;
  /** The evaluations waiting for the first value of the output; `null` when none is. */
  private waiting: WaitingEvaluation<T>[] | null = null;
  /**
   * The {@link update} that is running, or that ended while a part was
   * pending; `null` while the output delivers each source value.
   */
  private held: HeldUpdate<T> | null = null;
  /** The flush of an `UpdateBatch` that settled the followed source last. */
  private settled: Settlement | null = null;

  /** @param owner The output whose updates this output takes part in (see {@link update}). */
  constructor(owner: UpdateOwner | null) {
    super(subscribeToSwitchedOutput);
    this.owner = owner;
  }

  /** The source the output follows, or `null` before the first {@link next} and after {@link complete}. */
  get current$(): Observable<T> | null {
    return this.followed$;
  }

  /**
   * Follows `source` instead of the current source. A source whose stream
   * identity changed since the previous call is followed again.
   */
  next(source: SourceInput<T>): void {
    if (this.completed) {
      return;
    }
    const source$ = sourceStream(source);
    if (source === this.followed && source$ === this.followed$) {
      return;
    }
    this.disconnect();
    this.followed = source;
    this.followed$ = source$;
    this.evaluation = UNSET;
    // A flush that settled the previous source settles this one too.
    this.settled = null;
    const waiting = isExpressionSource(source) ? this.waiting : null;
    if (waiting !== null) {
      this.waiting = null;
      for (const evaluation of waiting) {
        evaluation.subscription?.unsubscribe();
      }
    }
    if (this.held?.running !== true) {
      this.owner?.joinUpdate(this);
    }
    if (this.observers !== null && this.observers.length > 0) {
      this.connect(source$);
    }
    if (waiting !== null) {
      this.handOver(waiting);
    }
  }

  /**
   * Runs `change`, which updates the current source in place or switches it,
   * and delivers at most one value for it.
   *
   * - The output keeps the latest value or error from its source during
   *   `change`. An output that this output owns, directly or through other
   *   owned outputs, and that switches sources or runs an update during
   *   `change` becomes a part of this update. It joins the innermost update
   *   that runs among its owners. Outputs outside this output's tree do not
   *   become parts.
   * - When `change` returns, a kept error is delivered. Otherwise the latest
   *   kept value is delivered unless a part is pending. A part is pending while
   *   it is subscribed to a source that has neither emitted nor completed
   *   since it switched sources, or while one of its own parts is pending.
   * - While a part is pending, the output keeps its latest value. It delivers
   *   the first value its source emits once no part is pending. It also
   *   delivers the kept value when the last pending part completes, fails, or
   *   loses its last subscriber without a value, because no value of that part
   *   can reach the output.
   * - Late subscribers receive the value delivered last; after a switch they
   *   receive nothing until the new source's value is delivered.
   */
  update(change: () => void): void {
    let held = this.held;
    if (held?.running) {
      change();
      return;
    }
    this.owner?.joinUpdate(this);
    if (held === null) {
      held = new HeldUpdate<T>();
      this.held = held;
    } else {
      // An awaited update keeps its parts, so a part that is still pending is waited for.
      held.running = true;
      held.value = UNSET;
    }
    try {
      change();
    } finally {
      this.endUpdate(held);
    }
  }

  joinUpdate(part: UpdatePart): void {
    const held = this.held;
    if (held?.running) {
      held.add(part);
    } else {
      this.owner?.joinUpdate(part);
    }
  }

  isPending(): boolean {
    if (this.isSourcePending()) {
      return true;
    }
    const parts = this.held?.parts ?? null;
    if (parts === null) {
      return false;
    }
    for (const part of parts) {
      if (part.isPending()) {
        return true;
      }
    }
    return false;
  }

  /** Whether the output is subscribed to a source that has neither delivered a value nor completed. */
  private isSourcePending(): boolean {
    const connection = this.connection;
    return connection !== null && !connection.received && !connection.done;
  }

  /** Ends the change of `held`: delivers what it kept, or awaits a pending part. */
  private endUpdate(held: HeldUpdate<T>): void {
    held.running = false;
    if (this.held !== held) {
      // Completed during the change.
      return;
    }
    if (held.error !== UNSET) {
      this.held = null;
      this.failObservers(held.error);
      return;
    }
    this.deliverHeld();
  }

  /** Delivers the value kept by an update that ended, once no part of it is pending. */
  private deliverHeld(): void {
    const held = this.held;
    if (held === null || held.running || this.isPending()) {
      return;
    }
    this.held = null;
    if (held.value !== UNSET) {
      this.emit(held.value);
    }
  }

  releaseHeld(): void {
    this.deliverHeld();
    this.owner?.releaseHeld();
  }

  /** Settles the source the output follows, once per flush. */
  override settleHeld(settlement: Settlement): void {
    if (this.settled === settlement) {
      return;
    }
    this.settled = settlement;
    const followed = this.followed;
    if (followed !== null) {
      settleSource(followed, settlement);
    }
  }

  settleRoot(settlement: Settlement): void {
    if (this.owner === null) {
      this.settleHeld(settlement);
    } else {
      this.owner.settleRoot(settlement);
    }
  }

  /**
   * Releases the values the owners' updates kept when `connection` ended
   * before its source delivered a value, because no value of this output can
   * reach them.
   */
  private releaseOwnersAfter(connection: SourceConnection<T>): void {
    if (!connection.received) {
      this.owner?.releaseHeld();
    }
  }

  evaluate(): MaybePromise<T> {
    if (this.evaluation !== UNSET) {
      return this.evaluation;
    }
    const followed = this.followed;
    const evaluation =
      followed !== null && isExpressionSource(followed)
        ? this.evaluateFollowed(followed)
        : this.firstValue();
    this.evaluation = evaluation;
    return evaluation;
  }

  /** Evaluates the current source, which is an {@link ExpressionSource}. */
  protected evaluateFollowed(source: ExpressionSource<T>): MaybePromise<T> {
    return source.evaluate();
  }

  /** Unsubscribes the source and completes every subscriber, now and later. */
  complete(): void {
    if (this.completed) {
      return;
    }
    this.completed = true;
    const connection = this.connection;
    this.disconnect();
    this.held = null;
    this.followed = null;
    this.followed$ = null;
    this.evaluation = UNSET;
    // The waiting evaluations are observers; completing them below fails them.
    this.waiting = null;
    const done = this.observers;
    this.observers = null;
    if (done !== null) {
      for (const observer of done) {
        observer.complete();
      }
    }
    if (connection !== null) {
      this.releaseOwnersAfter(connection);
    }
  }

  attach(subscriber: Subscriber<T>): TeardownLogic {
    if (this.completed) {
      subscriber.complete();
      return;
    }
    // Registered before the replay, so a subscriber that leaves during it
    // cannot tear down the source this subscriber is attaching to.
    (this.observers ??= []).push(subscriber);
    if (this.hasValue) {
      subscriber.next(this.latest as T);
    }
    if (this.connection === null && this.followed$ !== null) {
      this.connect(this.followed$);
    }
    return new SwitchedAttachment(this, subscriber);
  }

  /** Removes `subscriber`, and unsubscribes the source once no subscriber is left. */
  detach(subscriber: Subscriber<T>): void {
    const observers = this.observers;
    if (observers === null) {
      return;
    }
    const index = observers.indexOf(subscriber);
    if (index === -1) {
      return;
    }
    // Shifted in place: `splice` would allocate an array of the removed element.
    for (let i = index + 1; i < observers.length; i++) {
      observers[i - 1] = observers[i];
    }
    observers.pop();
    if (observers.length > 0) {
      return;
    }
    if (this.emitting > 0) {
      // Deferred past any `complete` the source emits synchronously next.
      queueMicrotask(() => this.teardownIfIdle());
    } else {
      this.teardownIfIdle();
    }
  }

  /** Delivers a value of the source of `connection`. */
  deliver(connection: SourceConnection<T>, value: T): void {
    if (connection !== this.connection) {
      return;
    }
    connection.received = true;
    const held = this.held;
    if (held !== null) {
      if (held.running || this.isPending()) {
        held.value = value;
        return;
      }
      this.held = null;
    }
    // The owners are not released here: the value can reach them later, through asynchronous work.
    this.emit(value);
  }

  private emit(value: T): void {
    this.latest = value;
    this.hasValue = true;
    // The waiting evaluations are observers, which receive the value.
    this.waiting = null;
    const observers = this.observers;
    if (observers === null) {
      return;
    }
    this.emitting++;
    try {
      if (observers.length === 1) {
        observers[0].next(value);
      } else {
        for (const observer of observers.slice()) {
          observer.next(value);
        }
      }
    } finally {
      this.emitting--;
    }
  }

  /** Delivers an error of the source of `connection` and resets the connection. */
  fail(connection: SourceConnection<T>, error: unknown): void {
    if (connection !== this.connection) {
      return;
    }
    this.connection = null;
    this.clearValue();
    const held = this.held;
    if (held?.running) {
      held.value = UNSET;
      held.error = error;
    } else {
      this.held = null;
      this.failObservers(error);
    }
    this.releaseOwnersAfter(connection);
  }

  private failObservers(error: unknown): void {
    this.waiting = null;
    const failed = this.observers;
    this.observers = null;
    if (failed === null) {
      return;
    }
    const delivered = this.deliveredError(error);
    for (const observer of failed) {
      observer.error(delivered);
    }
  }

  /**
   * Fails the evaluations waiting for a value when the source of `connection`
   * completed without one.
   */
  settle(connection: SourceConnection<T>): void {
    if (connection !== this.connection) {
      return;
    }
    const waiting = this.hasValue ? null : this.waiting;
    if (waiting !== null) {
      this.waiting = null;
      for (const evaluation of waiting) {
        evaluation.first.complete();
      }
    }
    this.releaseOwnersAfter(connection);
  }

  /** The error subscribers receive when the source fails with `error`. */
  protected deliveredError(error: unknown): unknown {
    return error;
  }

  /**
   * The first value of the output, read with a subscription that stays open
   * until the output completes.
   *
   * @throws CompletedWithoutValueError when the current source completed
   * without a value.
   */
  private firstValue(): MaybePromise<T> {
    if (!this.hasValue && this.connection?.done === true) {
      throw new CompletedWithoutValueError();
    }
    const first = new FirstValue<T>();
    const evaluation: WaitingEvaluation<T> = { first, subscription: null };
    // A replayed value reaches `first` during `subscribe`.
    if (!this.hasValue) {
      (this.waiting ??= []).push(evaluation);
    }
    evaluation.subscription = this.subscribe(first);
    return first.result();
  }

  /** Settles each of `waiting` with the evaluation of the current source. */
  private handOver(waiting: readonly WaitingEvaluation<T>[]): void {
    let result: MaybePromise<T>;
    try {
      result = this.evaluate();
    } catch (error) {
      for (const evaluation of waiting) {
        evaluation.first.error(error);
      }
      return;
    }
    for (const evaluation of waiting) {
      evaluation.first.adopt(result);
    }
  }

  private connect(source$: Observable<T>): void {
    const connection = new SourceConnection(this);
    this.connection = connection;
    const subscription = source$.subscribe(connection);
    if (this.connection === connection && !connection.done) {
      connection.subscription = subscription;
    } else {
      // Replaced, failed, or completed during the subscribe call.
      subscription.unsubscribe();
    }
  }

  private disconnect(): void {
    const connection = this.connection;
    this.connection = null;
    this.clearValue();
    const held = this.held;
    if (held !== null) {
      held.value = UNSET;
      held.error = UNSET;
    }
    connection?.subscription?.unsubscribe();
  }

  private clearValue(): void {
    this.hasValue = false;
    this.latest = undefined;
  }

  private teardownIfIdle(): void {
    const connection = this.connection;
    // A completed source keeps its value for replay and is not subscribed again.
    if (connection !== null && !connection.done && this.observers?.length === 0) {
      this.disconnect();
      this.releaseOwnersAfter(connection);
    }
  }
}

/**
 * The output that owns a {@link SwitchedOutput}. Switches and updates of an
 * owned output take part in the owner's updates.
 */
export interface UpdateOwner {
  /** Records `part` in the innermost running update of this output and its owners. */
  joinUpdate(part: UpdatePart): void;
  /**
   * Delivers the value kept by each ended update of this output and its owners
   * that has no pending part. Called when a part stops being pending without
   * a value.
   */
  releaseHeld(): void;
  /** Settles the output at the root of the ownership tree (see `UpdateBatch`). */
  settleRoot(settlement: Settlement): void;
}

/** An output whose pending state can delay an update's value. */
interface UpdatePart {
  /**
   * Whether the output is subscribed to a source that has neither delivered a
   * value nor completed since it switched, or a part of its update is pending.
   */
  isPending(): boolean;
}

/** What a {@link SwitchedOutput} keeps from an update until it delivers again. */
class HeldUpdate<T> {
  /** Whether the change of the update is running. */
  running = true;
  /** The latest source value since the change started. */
  value: T | typeof UNSET = UNSET;
  /** The source error during the change. */
  error: unknown = UNSET;
  /**
   * The owned outputs that switched, or ran an update, during the changes
   * since the output last delivered a value.
   */
  parts: UpdatePart[] | null = null;

  /** Records `part`. A duplicate only repeats a check of whether the part is pending. */
  add(part: UpdatePart): void {
    const parts = (this.parts ??= []);
    if (parts[parts.length - 1] !== part) {
      parts.push(part);
    }
  }
}

/** The subscribe function of every {@link SwitchedOutput}; rxjs calls it with the output as `this`. */
function subscribeToSwitchedOutput<T>(
  this: Observable<T>,
  subscriber: Subscriber<T>,
): TeardownLogic {
  return (this as SwitchedOutput<T>).attach(subscriber);
}

/** The observer of one subscription of a {@link SwitchedOutput} to its source. */
class SourceConnection<T> implements Observer<T> {
  private readonly output: SwitchedOutput<T>;
  subscription: Subscription | null = null;
  /** Whether the source delivered a value. */
  received = false;
  /** Whether the source completed. */
  done = false;

  constructor(output: SwitchedOutput<T>) {
    this.output = output;
  }

  next(value: T): void {
    this.output.deliver(this, value);
  }

  error(error: unknown): void {
    this.output.fail(this, error);
  }

  complete(): void {
    this.done = true;
    this.subscription = null;
    this.output.settle(this);
  }
}

/** An evaluation that reads the first value of a {@link SwitchedOutput} with a subscription. */
interface WaitingEvaluation<T> {
  first: FirstValue<T>;
  /** The subscription of {@link first} to the output; `null` while it subscribes. */
  subscription: Subscription | null;
}

export type { SourceConnection };

/** The teardown of one subscriber's attachment to a {@link SwitchedOutput}. */
class SwitchedAttachment<T> implements Unsubscribable {
  private readonly output: SwitchedOutput<T>;
  private readonly subscriber: Subscriber<T>;

  constructor(output: SwitchedOutput<T>, subscriber: Subscriber<T>) {
    this.output = output;
    this.subscriber = subscriber;
  }

  unsubscribe(): void {
    this.output.detach(this.subscriber);
  }
}
