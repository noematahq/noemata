/**
 * Handler invoked whenever a read, write, parse, or remove operation on the
 * underlying {@link Storage} throws. Useful for logging or surfacing storage
 * errors to the user. When omitted, errors are silently swallowed and a
 * fallback value is used instead.
 */
export type LocalStorageErrorHandler = (error: unknown) => void;

export interface LocalStorageStoreOptions {
  /**
   * Default error handler invoked for any read/write/parse/remove error that
   * is not given a per-call handler. See {@link LocalStorageErrorHandler}.
   */
  onError?: LocalStorageErrorHandler;
}

interface Subscription {
  onChange: () => void;
  onError: LocalStorageErrorHandler | undefined;
}

/**
 * Cache marker for a key that is known to have no stored value (either never
 * written, or removed). Distinct from a stored value that parses to `null`,
 * and never produced by `JSON.parse` (so it can't collide with a real value).
 */
const ABSENT = Symbol('ABSENT');

/**
 * Framework-agnostic wrapper around a {@link Storage} instance (e.g.
 * `window.localStorage`).
 *
 * The store is intentionally *not* global by itself — it takes a `Storage`
 * instance in its constructor so it can be injected and tested in isolation.
 * A ready-to-use {@link localStorageStore} singleton backed by
 * `window.localStorage` is also exported for convenience.
 *
 * It keeps an in-memory cache of parsed values that is the source of truth for
 * reads. The cache is populated lazily on {@link get} and updated on
 * {@link set}, {@link remove}, and incoming `storage` events from other
 * browsing contexts. This avoids re-parsing on every read, keeps every
 * subscriber in the same window consistent, and makes {@link get} return a
 * referentially stable value (so it is safe as a `useSyncExternalStore`
 * snapshot).
 *
 * Because the cache is authoritative and the browser does not emit a `storage`
 * event for same-window writes, all writes to the backing storage for keys read
 * through this store must go through {@link set}/{@link remove}. Code that
 * mutates the backing storage out-of-band (direct `localStorage.setItem`, or a
 * second store over the same `Storage`) must call {@link clearCache} afterwards,
 * otherwise reads keep serving the stale cached value.
 *
 * {@link subscribe} is a value-less "changed" notification: listeners are told
 * *that* a key changed, not *to what*, and call {@link get} to read the new
 * value (served from the cache). Subscribers are notified for same-window
 * writes ({@link set}/{@link remove}) as well as cross-window `storage` events.
 *
 * All operations are lenient: errors thrown by the underlying storage or by
 * JSON parsing are passed to an `onError` handler and otherwise swallowed,
 * falling back to the caller-provided initializer.
 *
 * To stay within the browser's localStorage quota, the cache is maintained in
 * least-recently-used order — {@link get} and {@link set} move the touched key
 * to the most-recently-used position. When a {@link set} fails with a quota
 * error, the least-recently-used key that has *no* active {@link subscribe}
 * subscriber is removed from both the backing storage and the cache and the
 * write is retried; this repeats until the write succeeds or no evictable key
 * remains (in which case the original error is reported). The browser's quota
 * is the only size check — there is no configured byte budget.
 *
 * Keys with active subscribers are never evicted. A live subscriber drives a
 * `useSyncExternalStore` snapshot through {@link get}, so dropping its cached
 * value would hand React a new, unstable reference; an in-use key is also
 * exactly what LRU should retain. Eviction deletes the chosen key's persisted
 * value permanently — these are best-effort UI state, so trading the coldest
 * unused entry to admit a new write is the intended behaviour.
 */
export class LocalStorageStore {
  readonly #storage: Storage | undefined;
  readonly #onError: LocalStorageErrorHandler | undefined;
  readonly #cache = new Map<string, unknown>();
  readonly #subscriptions = new Map<string, Set<Subscription>>();

  /**
   * @param storage - The backing {@link Storage}. May be `undefined` for
   *   non-browser / SSR environments, in which case reads fall back to the
   *   initializer and writes are no-ops (the in-memory cache and same-window
   *   notifications still work).
   * @param options - Optional behaviour, including a default `onError` handler.
   */
  constructor(storage: Storage | undefined, options?: LocalStorageStoreOptions) {
    this.#storage = storage;
    this.#onError = options?.onError;
  }

  #reportError(error: unknown, onError?: LocalStorageErrorHandler): void {
    (onError ?? this.#onError)?.(error);
  }

  /**
   * Returns the value at `key`, served from the in-memory cache when present.
   * On a cache miss, reads and parses from the backing storage and caches the
   * result. Falls back to `init()` when the key is absent, the storage is
   * unavailable, or the stored value cannot be parsed.
   */
  get<T>(key: string, init: () => T, onError?: LocalStorageErrorHandler): T {
    if (this.#cache.has(key)) {
      const cached = this.#cache.get(key);
      // A read makes this the most-recently-used key, so it is evicted last.
      this.#put(key, cached);
      return cached === ABSENT ? init() : (cached as T);
    }
    if (this.#storage === undefined) {
      return init();
    }
    try {
      const raw = this.#storage.getItem(key);
      if (raw === null) {
        this.#cache.set(key, ABSENT);
        return init();
      }
      const value = JSON.parse(raw) as T;
      this.#cache.set(key, value);
      return value;
    } catch (error) {
      // Cache absence so corrupt/unreadable data isn't re-read and re-reported
      // on every call, and so `get` returns a referentially stable fallback
      // (the caller's `init()` choice) across reads.
      this.#cache.set(key, ABSENT);
      this.#reportError(error, onError);
      return init();
    }
  }

  /**
   * Updates the cache, JSON-stringifies `value` and writes it to `key`, then
   * notifies subscribers. Write errors (e.g. quota exceeded) are reported to
   * `onError` and otherwise swallowed — the in-memory value is still updated.
   */
  set<T>(key: string, value: T, onError?: LocalStorageErrorHandler): void {
    this.#put(key, value);
    if (this.#storage !== undefined) {
      try {
        this.#writeWithEviction(this.#storage, key, JSON.stringify(value), onError);
      } catch (error) {
        // Only `JSON.stringify` can throw here — `setItem` failures (quota or
        // otherwise) are caught and reported inside `#writeWithEviction`.
        this.#reportError(error, onError);
      }
    }
    this.#notify(key);
  }

  /**
   * Marks `key` absent in the cache, removes it from storage, then notifies
   * subscribers. Errors are reported to `onError` and otherwise swallowed.
   */
  remove(key: string, onError?: LocalStorageErrorHandler): void {
    this.#cache.set(key, ABSENT);
    if (this.#storage !== undefined) {
      try {
        this.#storage.removeItem(key);
      } catch (error) {
        this.#reportError(error, onError);
      }
    }
    this.#notify(key);
  }

  /**
   * Drops the in-memory cache. The next {@link get} for each key re-reads from
   * the backing storage. Useful when the storage was modified out-of-band, or
   * to release memory. Does not touch the backing storage and does not notify.
   */
  clearCache(): void {
    this.#cache.clear();
  }

  /**
   * Subscribes to changes for `key`. The `onChange` listener is value-less: it
   * fires whenever the cached value for `key` may have changed — via a
   * same-window {@link set}/{@link remove} or a cross-window `storage` event —
   * and the consumer should call {@link get} to read the new value.
   *
   * `onError` is invoked when an incoming `storage` event for `key` carries a
   * value that cannot be parsed; the previous value is kept and `onChange` is
   * not fired.
   *
   * @returns An unsubscribe function.
   */
  subscribe(key: string, onChange: () => void, onError?: LocalStorageErrorHandler): () => void {
    let subscriptions = this.#subscriptions.get(key);
    if (subscriptions === undefined) {
      subscriptions = new Set();
      this.#subscriptions.set(key, subscriptions);
    }
    const subscription: Subscription = { onChange, onError };
    subscriptions.add(subscription);
    // `addEventListener` ignores duplicate (target, type, listener) triples, so
    // this is idempotent — no "attached" flag to keep in sync.
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', this.#handleStorageEvent);
    }

    return () => {
      const current = this.#subscriptions.get(key);
      if (current === undefined) {
        return;
      }
      current.delete(subscription);
      if (current.size === 0) {
        this.#subscriptions.delete(key);
      }
      if (this.#subscriptions.size === 0 && typeof window !== 'undefined') {
        window.removeEventListener('storage', this.#handleStorageEvent);
      }
    };
  }

  #notify(key: string): void {
    const subscriptions = this.#subscriptions.get(key);
    if (subscriptions === undefined) {
      return;
    }
    // Copy so unsubscribing within a listener can't disturb iteration.
    for (const subscription of [...subscriptions]) {
      subscription.onChange();
    }
  }

  /**
   * Inserts or overwrites `key`'s cached value at the most-recently-used
   * position. A plain `Map.set` keeps an existing key's insertion order, so the
   * delete-then-set is what actually refreshes its LRU recency.
   */
  #put(key: string, value: unknown): void {
    this.#cache.delete(key);
    this.#cache.set(key, value);
  }

  /** Whether `key` has at least one active same-window subscriber. */
  #isPinned(key: string): boolean {
    const subscriptions = this.#subscriptions.get(key);
    return subscriptions !== undefined && subscriptions.size > 0;
  }

  /**
   * Writes `serialized` to `key`, evicting least-recently-used entries to make
   * room whenever `setItem` reports the quota is full, and retrying after each
   * eviction. Stops when the write succeeds or there is nothing left to evict,
   * reporting the final error to `onError`. Non-quota errors are reported
   * immediately without evicting.
   *
   * Note that a value larger than all freeable space evicts every evictable
   * entry and still fails — inherent to LRU eviction without a byte budget.
   */
  #writeWithEviction(
    storage: Storage,
    key: string,
    serialized: string,
    onError?: LocalStorageErrorHandler,
  ): void {
    // A single cache cursor, created on the first quota failure and advanced
    // across retries, so the cache is scanned once (front-to-back, LRU first)
    // rather than re-scanned from the start after every eviction — eviction
    // stays O(n) however many entries must be freed.
    let cursor: IterableIterator<[string, unknown]> | undefined;
    for (;;) {
      try {
        storage.setItem(key, serialized);
        return;
      } catch (error) {
        if (!isQuotaExceededError(error)) {
          this.#reportError(error, onError);
          return;
        }
        cursor ??= this.#cache.entries();
        if (!this.#evictNext(storage, key, cursor)) {
          // Nothing left to free: report the quota error and give up.
          this.#reportError(error, onError);
          return;
        }
      }
    }
  }

  /**
   * Advances `cursor` to the next evictable cache entry — persisted (an `ABSENT`
   * marker frees no quota), not the key being written, and not pinned by an
   * active subscriber — and drops it from both `storage` and the cache. Driven
   * by `cursor.next()` rather than `for…of` so the cursor stays open and the
   * next call resumes where this one stopped. Returns whether an entry was
   * evicted. The entry is deleted outright (not tombstoned to `ABSENT`) so
   * repeated eviction can't grow the cache without bound; a later read of the
   * cold, just-evicted key simply re-reads its absence from storage.
   */
  #evictNext(
    storage: Storage,
    exclude: string,
    cursor: IterableIterator<[string, unknown]>,
  ): boolean {
    for (let entry = cursor.next(); !entry.done; entry = cursor.next()) {
      const [candidate, value] = entry.value;
      if (candidate === exclude || value === ABSENT || this.#isPinned(candidate)) {
        continue;
      }
      try {
        storage.removeItem(candidate);
      } catch {
        // Can't reclaim this one; advance to the next candidate.
        continue;
      }
      this.#cache.delete(candidate);
      return true;
    }
    return false;
  }

  /**
   * Reports a cross-window parse error to each distinct interested handler
   * exactly once. Subscribers without their own handler fall back to the
   * store-level one, so a single corrupt write never fans out into N reports
   * just because N subscribers share the default handler.
   */
  #reportParseError(key: string, error: unknown): void {
    const handlers = new Set<LocalStorageErrorHandler>();
    for (const subscription of this.#subscriptions.get(key) ?? []) {
      const handler = subscription.onError ?? this.#onError;
      if (handler !== undefined) {
        handlers.add(handler);
      }
    }
    if (handlers.size === 0 && this.#onError !== undefined) {
      handlers.add(this.#onError);
    }
    for (const handler of handlers) {
      handler(error);
    }
  }

  readonly #handleStorageEvent = (event: StorageEvent): void => {
    if (event.storageArea !== this.#storage) {
      return;
    }
    // A `null` key means the whole storage area was cleared.
    if (event.key === null) {
      this.#cache.clear();
      for (const key of [...this.#subscriptions.keys()]) {
        this.#notify(key);
      }
      return;
    }
    const key = event.key;
    if (event.newValue === null) {
      this.#put(key, ABSENT);
      this.#notify(key);
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(event.newValue);
    } catch (error) {
      // Keep the previous cached value; report to interested handlers once each.
      this.#reportParseError(key, error);
      return;
    }
    this.#put(key, parsed);
    this.#notify(key);
  };
}

/**
 * Best-effort, cross-browser detection of a storage-quota error. Modern engines
 * throw a `QuotaExceededError` {@link DOMException}; older Firefox and WebKit
 * builds use the legacy name/code variants also checked here. Guarded for
 * environments without a `DOMException` global (e.g. older SSR runtimes).
 */
function isQuotaExceededError(error: unknown): boolean {
  if (typeof DOMException === 'undefined' || !(error instanceof DOMException)) {
    return false;
  }
  return (
    error.name === 'QuotaExceededError' ||
    error.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    error.code === 22 ||
    error.code === 1014
  );
}

/**
 * Resolves `window.localStorage` when available, returning `undefined` in
 * non-browser / SSR environments (and when access throws, e.g. blocked by
 * browser privacy settings) so importing the singleton never crashes.
 */
function resolveLocalStorage(): Storage | undefined {
  try {
    if (typeof window === 'undefined') {
      return undefined;
    }
    return window.localStorage;
  } catch {
    return undefined;
  }
}

/**
 * Ready-to-import singleton backed by `window.localStorage`. Guarded for
 * SSR / non-browser environments: when no storage is available, reads fall
 * back to the initializer and writes are no-ops.
 */
export const localStorageStore = new LocalStorageStore(resolveLocalStorage());
