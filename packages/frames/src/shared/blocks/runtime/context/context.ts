import { BehaviorSubject, ReplaySubject, switchAll } from 'rxjs';
import type { Observable, Subscriber, TeardownLogic } from 'rxjs';
import { SharedReplay } from '../../util/abortable_share_replay.ts';
import {
  FirstValue,
  isExpressionSource,
  SourceStream,
  type MaybePromise,
} from '../expressions/expression_source.ts';
import { settleSource, type Settlement } from '../expressions/update_batch.ts';
import { circularResolutionError } from './circular_resolution.ts';
import {
  ContextKeyAlreadyDeclaredError,
  ContextKeyNotFoundError,
  ContextSetComputedError,
} from './context_errors.ts';
import type { ContextKeyLike } from './context_key.ts';
import { EntryRevalidation } from './entry_revalidation.ts';
import type { ReadableContext } from './readable_context.ts';

export { ContextKeyAlreadyDeclaredError, ContextKeyNotFoundError, ContextSetComputedError };

interface ContextDebugEntry {
  kind: 'binding' | 'computed';
  hasValue: boolean;
  lastValue: unknown;
}

export interface ContextDebugInfo {
  entries: Map<ContextKeyLike, ContextDebugEntry>;
  parent: ContextDebugInfo | null;
}

/**
 * A Context is a key-value store that flows down the block tree.
 *
 * Each key has two parts:
 * - **source**: the raw Observable (compiled expression or BehaviorSubject).
 * - **subscription**: a `ReplaySubject<Observable>(1)` that emits the
 *   current source. `get(key)` returns the subscription directly, so
 *   consumers receive `Observable<Observable<T>>`.
 *
 * Sources are installed one key at a time by `publish()`, or as a batch by
 * `update()`, which additionally removes the keys its batch drops. Replacing a
 * source makes the subscription emit it, so existing subscribers transparently
 * switch; re-installing the *same* source is a no-op.
 *
 * `setBindingValue(key, value)` is the only write path for a binding's *value*
 * and requires the source to be a `BehaviorSubject`.
 */
export class Context implements ReadableContext {
  private readonly parent: Context | null;
  /** Lookup may include an overlay; the concrete parent still owns disposal. */
  private readonly parentScope: ReadableContext | null;

  /**
   * The raw Observable for each key. For `BehaviorSubject` keys this
   * is the `BehaviorSubject` itself (used by `setBindingValue` and
   * `update()` to detect binding identity). For computed keys this is
   * the latest compiled Observable.
   */
  private readonly sources = new Map<ContextKeyLike, Observable<unknown>>();

  /**
   * Subscription proxies — each key's `ReplaySubject` emits the
   * current source Observable. This is what `get()` returns directly.
   */
  private readonly subscriptions = new Map<ContextKeyLike, ReplaySubject<Observable<unknown>>>();

  /**
   * The flattened value stream of each key read through {@link value$}, shared
   * by every reader of the key's slot. Dropped with the slot.
   */
  private readonly values = new Map<ContextKeyLike, Observable<unknown>>();

  private readonly children = new Set<Context>();
  private lastUpdateKeys: Set<ContextKeyLike> | null = null;

  /**
   * The re-execution state of each `extend` entry this context declares, kept
   * while the key stays declared, across source replacements.
   */
  private readonly revalidations = new Map<ContextKeyLike, EntryRevalidation>();

  /**
   * Keys installed by {@link publish} since the last {@link update}. They are
   * swept alongside `lastUpdateKeys` so a key published on a cycle that never
   * reached its `update()` can still be removed.
   */
  private readonly publishedKeys = new Set<ContextKeyLike>();

  constructor(options?: { parent?: Context; scope?: ReadableContext }) {
    this.parent = options?.parent ?? null;
    this.parentScope = options?.scope ?? this.parent;

    if (this.parent) {
      this.parent.register(this);
    }
  }

  private register(child: Context): void {
    this.children.add(child);
  }

  private unregister(child: Context): void {
    this.children.delete(child);
  }

  /**
   * Store an Observable for a key. Creates a subscription proxy that
   * emits the source Observable. Throws if the key is already declared
   * in this context (shadowing a parent key is allowed).
   */
  set(key: ContextKeyLike, value$: Observable<unknown>): void {
    if (this.subscriptions.has(key)) {
      throw new ContextKeyAlreadyDeclaredError(key, this);
    }
    this.setSource(key, value$);
  }

  /**
   * Set a binding's value. The source must be a `BehaviorSubject`;
   * throws `ContextSetComputedError` if it is a plain Observable, or
   * `ContextKeyNotFoundError` if not found.
   */
  setBindingValue<T>(key: ContextKeyLike<T>, value: T): void {
    const source = this.sources.get(key);
    if (source) {
      if (source instanceof BehaviorSubject) {
        source.next(value);
        return;
      }
      throw new ContextSetComputedError(key, this);
    }
    const owner = this.resolveOwner(key);
    if (owner && owner !== this) {
      owner.setBindingValue(key, value);
      return;
    }
    if (this.has(key)) {
      throw new ContextSetComputedError(key, this);
    }
    throw new ContextKeyNotFoundError(key, this);
  }

  /**
   * Get the subscription for a context value. Returns
   * `Observable<Observable<T>>` — emits a new inner Observable when
   * the source is replaced.
   */
  get<T = unknown>(key: ContextKeyLike<T>): Observable<Observable<T>> {
    const subscription = this.subscriptions.get(key);
    if (subscription) {
      return subscription as Observable<Observable<T>>;
    }

    if (this.parentScope) {
      return this.parentScope.get<T>(key);
    }

    throw new ContextKeyNotFoundError(key, this);
  }

  /**
   * The values of the source currently installed for `key`, following source
   * replacements. Readers of the same slot share one subscription to it, and
   * the subscription ends when the last reader unsubscribes. A read made while
   * the entry is subscribing and before its first value errors with the
   * entry's cycle error (see `circular_resolution.ts`).
   *
   * The stream is a {@link SourceStream}. Its `evaluate()` reads the current
   * source once: with `evaluate()` when the source is an `ExpressionSource`,
   * with `getValue()` when it is a `BehaviorSubject`, and otherwise with the
   * first value of the shared stream.
   */
  value$<T = unknown>(key: ContextKeyLike<T>): Observable<T> {
    const subscription = this.subscriptions.get(key);
    if (!subscription) {
      return this.valueFromAncestors$<T>(key);
    }
    let value$ = this.values.get(key);
    if (!value$) {
      value$ = new ContextValue(
        this,
        key,
        this.sources,
        new SharedReplay(subscription.pipe(switchAll())),
      );
      this.values.set(key, value$);
    }
    return value$ as Observable<T>;
  }

  /** {@link value$} resolved from the parent, skipping this context's own entry. */
  valueFromAncestors$<T = unknown>(key: ContextKeyLike<T>): Observable<T> {
    if (this.parentScope) {
      return this.parentScope.value$<T>(key);
    }
    throw new ContextKeyNotFoundError(key, this);
  }

  /**
   * Resolve `key` starting at the parent — skipping this context's own
   * entry. The view an `extend` entry's expression gets for its **own**
   * name, so `x: { "@expr/get_context": "x" }` derives from the enclosing
   * scope instead of recursing into its own slot.
   */
  getFromAncestors<T = unknown>(key: ContextKeyLike<T>): Observable<Observable<T>> {
    if (this.parentScope) {
      return this.parentScope.get<T>(key);
    }
    throw new ContextKeyNotFoundError(key, this);
  }

  /** Whether any ancestor (not this context itself) declares `key`. */
  hasInAncestors(key: ContextKeyLike): boolean {
    return this.parentScope?.has(key) ?? false;
  }

  /**
   * Declare keys ahead of their sources: each key that is not yet declared
   * gets an empty subscription slot that emits nothing until {@link publish}
   * (or {@link update}) pushes its source. `@block/context` declares its whole
   * `extend` key set before compiling the entries, so an entry's expression
   * that reads a **sibling** — even eagerly, at compile time — subscribes the
   * sibling's slot instead of falling through to the parent chain, and
   * resolves as soon as that sibling compiles. Already-declared keys are left
   * untouched.
   */
  declare(keys: Iterable<ContextKeyLike>): void {
    for (const key of keys) {
      if (!this.subscriptions.has(key)) {
        this.subscriptions.set(key, new ReplaySubject<Observable<unknown>>(1));
      }
      // Created with the slot, so an entry compiled before the one it reads
      // attaches to the sibling's state at once.
      this.revalidationOf(key);
    }
  }

  /**
   * Check whether a key is declared in this context or any ancestor.
   */
  has(key: ContextKeyLike): boolean {
    if (this.subscriptions.has(key)) {
      return true;
    }
    return this.parentScope?.has(key) ?? false;
  }

  /**
   * The context that declares `key` — this context or the nearest ancestor
   * with its own entry — or `null` when the key is not declared anywhere in
   * the chain (e.g. it only exists in a `ScopeOverlay` above this chain).
   */
  resolveOwner(key: ContextKeyLike): Context | null {
    if (this.subscriptions.has(key)) {
      return this;
    }
    return this.resolveAncestorOwner(key);
  }

  /** Resolve a binding owner without considering this context's own entries. */
  resolveAncestorOwner(key: ContextKeyLike): Context | null {
    return this.parentScope?.resolveOwner(key) ?? null;
  }

  /**
   * How this context's own entry for `key` is backed: a writable `binding`
   * (`BehaviorSubject`) or a `computed` source. `undefined` when the key is
   * not declared in this context itself — ancestors are not consulted; use
   * {@link resolveOwner} first.
   */
  ownKind(key: ContextKeyLike): 'binding' | 'computed' | undefined {
    const source = this.sources.get(key);
    if (!source) {
      return undefined;
    }
    return source instanceof BehaviorSubject ? 'binding' : 'computed';
  }

  createChild(scope: ReadableContext = this): Context {
    return new Context({ parent: this, scope });
  }

  /**
   * The re-execution state of this context's own `extend` entry for `key`,
   * created on first use. Ancestors are not consulted; resolve the owner first
   * ({@link resolveOwner}).
   */
  revalidationOf(key: ContextKeyLike): EntryRevalidation {
    let revalidation = this.revalidations.get(key);
    if (!revalidation) {
      revalidation = new EntryRevalidation();
      this.revalidations.set(key, revalidation);
    }
    return revalidation;
  }

  /** The re-execution state of this context's own entry for `key`, or `null` when no `extend` created one. */
  peekRevalidation(key: ContextKeyLike): EntryRevalidation | null {
    return this.revalidations.get(key) ?? null;
  }

  /**
   * Batch update values from expressions compiled by `@block/context`.
   * Each entry is published per {@link publish}; keys absent from this call
   * are removed, whether they arrived through a previous `update()` or through
   * a bare {@link publish} on a cycle that never reached its `update()`.
   */
  update(entries: Record<string, Observable<unknown>>): void {
    const newKeys = new Set<ContextKeyLike>(Object.keys(entries));

    for (const key of new Set([...(this.lastUpdateKeys ?? []), ...this.publishedKeys])) {
      if (!newKeys.has(key)) {
        this.removeSource(key);
      }
    }

    for (const [key, value$] of Object.entries(entries)) {
      this.publish(key, value$);
    }

    this.publishedKeys.clear();
    this.lastUpdateKeys = newKeys;
  }

  /**
   * Set or replace the source for a single key:
   *
   * - Unchanged source: kept as-is, so subscribers and the current value
   *   survive and consumers don't resubscribe for nothing.
   * - Existing (or pre-{@link declare}d) slot: the new source is pushed into
   *   it and subscribers switch to it.
   * - Otherwise: a new slot is created.
   *
   * Identity is the whole test, including between two `BehaviorSubject`s.
   * An expression instance keeps a binding's value across cycles by holding
   * its subject for its lifetime. A different subject means the binding was
   * rebuilt (`@expr/local_state` under a changed key), and consumers have to
   * follow the new subject. Reusing the old subject would leave the instance
   * owning a subject nothing reads while consumers read one nothing writes.
   *
   * `@block/context` publishes each `extend` entry the moment it compiles, so
   * a later entry can resolve it. A key published this way is remembered until
   * the next {@link update}, which then owns whether it survives — otherwise a
   * cycle that suspended before reaching its `update()` would strand the key
   * in this context, shadowing the ancestor's binding for good.
   *
   * Returns whether the slot's source actually changed, so a caller can tell
   * real progress from a no-op republish.
   */
  publish(key: ContextKeyLike, value$: Observable<unknown>): boolean {
    const existing = this.sources.get(key);
    if (existing === value$) {
      return false;
    }

    this.publishedKeys.add(key);
    const subscription = this.subscriptions.get(key);
    if (subscription) {
      subscription.next(value$);
      this.sources.set(key, value$);
      return true;
    }
    this.setSource(key, value$);
    return true;
  }

  debug(): ContextDebugInfo {
    const entries = new Map<ContextKeyLike, ContextDebugEntry>();

    for (const [key, source] of this.sources) {
      if (source instanceof BehaviorSubject) {
        entries.set(key, {
          kind: 'binding',
          hasValue: true,
          lastValue: source.getValue(),
        });
      } else {
        entries.set(key, {
          kind: 'computed',
          hasValue: true,
          lastValue: undefined,
        });
      }
    }

    return {
      entries,
      parent: this.parent?.debug() ?? null,
    };
  }

  dispose(): void {
    for (const subscription of this.subscriptions.values()) {
      subscription.complete();
    }
    for (const source of this.sources.values()) {
      if (source instanceof BehaviorSubject) {
        source.complete();
      }
    }
    this.subscriptions.clear();
    this.values.clear();
    this.sources.clear();
    for (const revalidation of this.revalidations.values()) {
      revalidation.dispose();
    }
    this.revalidations.clear();

    for (const child of this.children) {
      child.dispose();
    }
    this.children.clear();

    if (this.parent) {
      this.parent.unregister(this);
    }
  }

  /**
   * Create a subscription (`ReplaySubject`) for a key and push the
   * initial source Observable into it.
   */
  private setSource(key: ContextKeyLike, value$: Observable<unknown>): void {
    const subscription = new ReplaySubject<Observable<unknown>>(1);
    subscription.next(value$);
    this.subscriptions.set(key, subscription);
    this.sources.set(key, value$);
  }

  /**
   * Complete and remove a key's subscription and source.
   */
  private removeSource(key: ContextKeyLike): void {
    const subscription = this.subscriptions.get(key);
    if (subscription) {
      subscription.complete();
    }
    this.subscriptions.delete(key);
    this.values.delete(key);

    const source = this.sources.get(key);
    if (source instanceof BehaviorSubject) {
      source.complete();
    }
    this.sources.delete(key);

    this.revalidations.get(key)?.dispose();
    this.revalidations.delete(key);
  }
}

/** The value stream of one key of a {@link Context}, shared by its readers. */
class ContextValue<T> extends SourceStream<T> {
  private readonly context: Context;
  private readonly key: ContextKeyLike;
  /** The sources of {@link context}, by key. */
  private readonly sources: ReadonlyMap<ContextKeyLike, Observable<unknown>>;
  private readonly shared: SharedReplay<T>;
  /** The plain source {@link evaluation} read. */
  private evaluated: Observable<unknown> | undefined = undefined;
  private evaluation: FirstValue<T> | null = null;

  constructor(
    context: Context,
    key: ContextKeyLike,
    sources: ReadonlyMap<ContextKeyLike, Observable<unknown>>,
    shared: SharedReplay<T>,
  ) {
    super(subscribeToContextValue);
    this.context = context;
    this.key = key;
    this.sources = sources;
    this.shared = shared;
  }

  attach(subscriber: Subscriber<T>): TeardownLogic {
    const cycle = circularResolutionError(this.context, this.key);
    if (cycle) {
      subscriber.error(cycle);
      return;
    }
    return this.shared.attach(subscriber);
  }

  /** Settles the source currently installed for the key. */
  override settleHeld(settlement: Settlement): void {
    const source = this.sources.get(this.key);
    if (source !== undefined) {
      settleSource(source, settlement);
    }
  }

  evaluate(): MaybePromise<T> {
    const source = this.sources.get(this.key);
    if (source instanceof BehaviorSubject) {
      return source.getValue() as T;
    }
    if (source !== undefined && isExpressionSource(source)) {
      return source.evaluate() as MaybePromise<T>;
    }
    // A plain source, or a key declared without a source yet: the first value
    // of the shared stream, read once per source.
    if (this.evaluation === null || source !== this.evaluated) {
      this.evaluated = source;
      this.evaluation = FirstValue.subscribe<T>(this, null);
    }
    return this.evaluation.result();
  }
}

function subscribeToContextValue<T>(this: Observable<T>, subscriber: Subscriber<T>): TeardownLogic {
  return (this as ContextValue<T>).attach(subscriber);
}
