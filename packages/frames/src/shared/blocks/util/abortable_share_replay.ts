import { Observable } from 'rxjs';
import type {
  Observer,
  OperatorFunction,
  Subscriber,
  Subscription,
  TeardownLogic,
  Unsubscribable,
} from 'rxjs';

/**
 * Multicasts the source and replays its latest value to new subscribers.
 *
 * Behaves like `shareReplay({ bufferSize: 1, refCount: true })` while
 * the source is in-flight: when the last subscriber unsubscribes, the
 * source is torn down (propagating aborts through any `finalize` /
 * AbortController upstream).
 *
 * After the source `complete`s, the replay buffer is latched
 * permanently — late subscribers receive the final value without
 * re-triggering the source. On `error`, the operator resets so the
 * next subscribe re-subscribes to the source (matching
 * `shareReplay`'s default).
 *
 * Teardown that is triggered *during* a source emission — a take-one consumer
 * such as `firstValueFrom`, which unsubscribes the instant it receives the
 * value — is deferred by a microtask rather than run synchronously. Many
 * sources (notably `from(Promise)`) emit their value and `complete` back to
 * back in the same tick; running teardown synchronously inside the `next`
 * delivery would cancel the source before that `complete` lands, so the buffer
 * would never latch and the next subscribe would re-run the source. Deferring
 * lets the imminent `complete` win and latch. Teardown triggered while idle
 * (the source has emitted nothing this tick, e.g. an unmount) stays synchronous,
 * so aborts still propagate immediately.
 *
 * A source that emits synchronously can deliver a value to a consumer that
 * subscribes this operator again before the source subscription is stored — a
 * diamond, e.g. two context `extend` entries reading a third. That re-entrant
 * subscriber joins the connection being established instead of starting a
 * second one, which would re-run the source and push a duplicate value at
 * every existing subscriber.
 *
 * The operator keeps the latest value and the subscriber list itself rather
 * than in a `ReplaySubject`, so a subscription allocates only its teardown,
 * and an emission to a single subscriber copies nothing.
 */
export function abortableShareReplay<T>(): OperatorFunction<T, T> {
  return (source: Observable<T>): Observable<T> => new SharedReplay(source);
}

/**
 * The state of one {@link abortableShareReplay} application, its source
 * observer, and the observable its consumers subscribe to. Use {@link attach}
 * directly to run a check in the same subscribe call that attaches the
 * subscriber.
 */
export class SharedReplay<T> extends Observable<T> implements Observer<T> {
  private readonly upstream: Observable<T>;
  /**
   * The attached subscribers. `null` before the first attach and after the
   * source completes or fails, so neither end stores a new array in a share
   * that has usually been promoted by then.
   */
  private observers: Subscriber<T>[] | null = null;
  private hasValue = false;
  private latest: T | undefined;
  private completed = false;
  /** Whether a source subscription is live or being established. */
  private connected = false;
  private sourceSub: Subscription | null = null;
  /** Counts connection attempts, so a nested reconnect keeps its own subscription. */
  private attempts = 0;
  /** The depth of source `next` deliveries in progress. */
  private emitting = 0;

  constructor(upstream: Observable<T>) {
    super(subscribeToShare);
    this.upstream = upstream;
  }

  attach(subscriber: Subscriber<T>): TeardownLogic {
    if (this.completed) {
      if (this.hasValue) {
        subscriber.next(this.latest as T);
      }
      subscriber.complete();
      return;
    }
    // Registered before the replay, so a subscriber that leaves during it
    // cannot tear down the source this subscriber is attaching to.
    (this.observers ??= []).push(subscriber);
    if (this.hasValue) {
      subscriber.next(this.latest as T);
    }
    if (!this.connected) {
      this.connect();
    }
    return new ShareAttachment(this, subscriber);
  }

  next(value: T): void {
    const observers = this.observers;
    this.latest = value;
    this.hasValue = true;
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

  error(error: unknown): void {
    const failed = this.observers;
    this.observers = null;
    this.reset();
    if (failed === null) {
      return;
    }
    for (const observer of failed) {
      observer.error(error);
    }
  }

  complete(): void {
    const done = this.observers;
    this.observers = null;
    this.completed = true;
    this.connected = false;
    this.sourceSub = null;
    if (done === null) {
      return;
    }
    for (const observer of done) {
      observer.complete();
    }
  }

  /** Removes `subscriber`, and tears down the source once no subscriber is left. */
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

  private connect(): void {
    this.connected = true;
    const attempt = ++this.attempts;
    const subscription = this.upstream.subscribe(this);
    if (this.connected && this.attempts === attempt) {
      this.sourceSub = subscription;
    } else {
      // Torn down, completed, failed or reconnected during the subscribe call.
      subscription.unsubscribe();
    }
  }

  private teardownIfIdle(): void {
    // A share without subscribers is never connected once its list is `null`.
    if (this.connected && this.observers?.length === 0) {
      this.sourceSub?.unsubscribe();
      this.reset();
    }
  }

  private reset(): void {
    this.sourceSub = null;
    this.connected = false;
    this.hasValue = false;
    this.latest = undefined;
  }
}

/** The subscribe function of every {@link SharedReplay}; rxjs calls it with the share as `this`. */
function subscribeToShare<T>(this: Observable<T>, subscriber: Subscriber<T>): TeardownLogic {
  return (this as SharedReplay<T>).attach(subscriber);
}

/** The teardown of one subscriber's attachment to a {@link SharedReplay}. */
class ShareAttachment<T> implements Unsubscribable {
  private readonly share: SharedReplay<T>;
  private readonly subscriber: Subscriber<T>;

  constructor(share: SharedReplay<T>, subscriber: Subscriber<T>) {
    this.share = share;
    this.subscriber = subscriber;
  }

  unsubscribe(): void {
    this.share.detach(this.subscriber);
  }
}
