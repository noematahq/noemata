// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { LocalStorageStore } from './local_storage_store.ts';

const KEY = 'test:key';

let store: LocalStorageStore;

/**
 * Subscribes via `store` and registers the returned unsubscribe so it is
 * cleaned up after each test — otherwise leaked `storage` listeners from one
 * test fire during another test's `dispatchEvent`.
 */
const unsubscribes: Array<() => void> = [];
function subscribe(...args: Parameters<LocalStorageStore['subscribe']>): () => void {
  const unsubscribe = store.subscribe(...args);
  unsubscribes.push(unsubscribe);
  return unsubscribe;
}

/**
 * A {@link Storage} that holds at most `capacity` entries and throws a
 * `QuotaExceededError` when `setItem` would exceed it, mirroring how the browser
 * rejects writes once the localStorage quota is full. Used to exercise LRU
 * eviction without depending on jsdom's (unbounded) localStorage.
 */
function createQuotaStorage(capacity: number): Storage {
  const entries = new Map<string, string>();
  return {
    get length() {
      return entries.size;
    },
    clear() {
      entries.clear();
    },
    key(index: number) {
      return [...entries.keys()][index] ?? null;
    },
    getItem(key: string) {
      return entries.has(key) ? entries.get(key)! : null;
    },
    setItem(key: string, value: string) {
      if (!entries.has(key) && entries.size >= capacity) {
        throw new DOMException('quota exceeded', 'QuotaExceededError');
      }
      entries.set(key, value);
    },
    removeItem(key: string) {
      entries.delete(key);
    },
  };
}

/**
 * Like {@link createQuotaStorage} but bounded by total serialized size (key +
 * value lengths) rather than entry count, so a single large write can require
 * evicting several entries to fit.
 */
function createByteQuotaStorage(maxBytes: number): Storage {
  const entries = new Map<string, string>();
  const usedBytes = (ignore?: string) =>
    [...entries].reduce((total, [key, value]) => {
      return key === ignore ? total : total + key.length + value.length;
    }, 0);
  return {
    get length() {
      return entries.size;
    },
    clear() {
      entries.clear();
    },
    key(index: number) {
      return [...entries.keys()][index] ?? null;
    },
    getItem(key: string) {
      return entries.has(key) ? entries.get(key)! : null;
    },
    setItem(key: string, value: string) {
      if (usedBytes(key) + key.length + value.length > maxBytes) {
        throw new DOMException('quota exceeded', 'QuotaExceededError');
      }
      entries.set(key, value);
    },
    removeItem(key: string) {
      entries.delete(key);
    },
  };
}

beforeEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
  store = new LocalStorageStore(window.localStorage);
});

afterEach(() => {
  for (const unsubscribe of unsubscribes.splice(0)) {
    unsubscribe();
  }
  localStorage.clear();
});

describe('LocalStorageStore', () => {
  describe('get', () => {
    it('returns init() when the key is absent', () => {
      expect(store.get(KEY, () => 42)).toBe(42);
    });

    it('returns the stored, parsed value when present', () => {
      localStorage.setItem(KEY, JSON.stringify(99));
      expect(store.get(KEY, () => 42)).toBe(99);
    });

    it('returns init() and does not throw when the stored JSON is malformed', () => {
      localStorage.setItem(KEY, 'not-json{{');
      expect(store.get(KEY, () => 'default')).toBe('default');
    });

    it('parses object values', () => {
      localStorage.setItem(KEY, JSON.stringify({ a: 1, b: 'hello' }));
      expect(store.get(KEY, () => ({}))).toEqual({ a: 1, b: 'hello' });
    });

    it('falls back to init() when no storage is available', () => {
      const noStorage = new LocalStorageStore(undefined);
      expect(noStorage.get(KEY, () => 'fallback')).toBe('fallback');
    });

    it('serves a cached value without re-reading storage', () => {
      localStorage.setItem(KEY, JSON.stringify(1));
      expect(store.get(KEY, () => 0)).toBe(1);

      const getItem = vi.spyOn(Storage.prototype, 'getItem');
      expect(store.get(KEY, () => 0)).toBe(1);
      expect(getItem).not.toHaveBeenCalled();
    });

    it('caches absence so init() is stable across reads', () => {
      const init = vi.fn(() => 'x');
      expect(store.get(KEY, init)).toBe('x');

      const getItem = vi.spyOn(Storage.prototype, 'getItem');
      expect(store.get(KEY, init)).toBe('x');
      expect(getItem).not.toHaveBeenCalled();
    });

    it('returns a referentially stable snapshot for an absent key', () => {
      // A fixed `init` reference makes get() a valid useSyncExternalStore
      // snapshot: identical reads must be Object.is-equal.
      const fallback = { isOpen: false };
      const init = () => fallback;
      expect(store.get(KEY, init)).toBe(store.get(KEY, init));
    });

    it('caches absence after a malformed read so init() is not re-parsed or re-reported', () => {
      localStorage.setItem(KEY, 'not-json{{');
      const onError = vi.fn();
      expect(store.get(KEY, () => 'default', onError)).toBe('default');

      const getItem = vi.spyOn(Storage.prototype, 'getItem');
      expect(store.get(KEY, () => 'default', onError)).toBe('default');
      expect(getItem).not.toHaveBeenCalled();
      expect(onError).toHaveBeenCalledOnce();
    });
  });

  describe('set', () => {
    it('JSON-stringifies and persists the value', () => {
      store.set(KEY, { x: 1, y: 2 });
      expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ x: 1, y: 2 });
    });

    it('round-trips through get without touching storage again', () => {
      store.set(KEY, 7);
      const getItem = vi.spyOn(Storage.prototype, 'getItem');
      expect(store.get(KEY, () => 0)).toBe(7);
      expect(getItem).not.toHaveBeenCalled();
    });

    it('updates the cache even when no storage is available', () => {
      const noStorage = new LocalStorageStore(undefined);
      noStorage.set(KEY, 5);
      expect(noStorage.get(KEY, () => 0)).toBe(5);
    });

    it('updates the cache even when the write throws', () => {
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('QuotaExceededError');
      });
      store.set(KEY, 11);
      expect(store.get(KEY, () => 0)).toBe(11);
    });
  });

  describe('remove', () => {
    it('removes the key and reverts get() to init()', () => {
      store.set(KEY, 1);
      store.remove(KEY);
      expect(localStorage.getItem(KEY)).toBeNull();
      expect(store.get(KEY, () => 'gone')).toBe('gone');
    });

    it('is a no-op on storage when no storage is available', () => {
      const noStorage = new LocalStorageStore(undefined);
      expect(() => noStorage.remove(KEY)).not.toThrow();
    });
  });

  describe('subscribe — same-window notifications', () => {
    it('notifies on set, and get() returns the new value', () => {
      const onChange = vi.fn(() => {
        expect(store.get(KEY, () => 0)).toBe(123);
      });
      subscribe(KEY, onChange);

      store.set(KEY, 123);

      expect(onChange).toHaveBeenCalledOnce();
    });

    it('notifies on remove, and get() reverts to init()', () => {
      store.set(KEY, 1);
      const onChange = vi.fn(() => {
        expect(store.get(KEY, () => 'gone')).toBe('gone');
      });
      subscribe(KEY, onChange);

      store.remove(KEY);

      expect(onChange).toHaveBeenCalledOnce();
    });

    it('does not notify for set on a different key', () => {
      const onChange = vi.fn();
      subscribe(KEY, onChange);

      store.set('other:key', 1);

      expect(onChange).not.toHaveBeenCalled();
    });

    it('fans out to multiple subscribers on the same key', () => {
      const a = vi.fn();
      const b = vi.fn();
      subscribe(KEY, a);
      subscribe(KEY, b);

      store.set(KEY, 1);

      expect(a).toHaveBeenCalledOnce();
      expect(b).toHaveBeenCalledOnce();
    });

    it('stops notifying after unsubscribe', () => {
      const onChange = vi.fn();
      const unsubscribe = subscribe(KEY, onChange);
      unsubscribe();

      store.set(KEY, 1);

      expect(onChange).not.toHaveBeenCalled();
    });

    it('tolerates unsubscribing during notification', () => {
      const calls: string[] = [];
      const unsubscribeA = subscribe(KEY, () => {
        calls.push('a');
        unsubscribeA();
      });
      subscribe(KEY, () => {
        calls.push('b');
      });

      store.set(KEY, 1);

      expect(calls).toEqual(['a', 'b']);
    });
  });

  describe('subscribe — cross-window storage events', () => {
    function dispatchStorage(init: Partial<StorageEventInit>): void {
      window.dispatchEvent(new StorageEvent('storage', { storageArea: localStorage, ...init }));
    }

    it('notifies and updates the cache for events on the same key', () => {
      const onChange = vi.fn(() => {
        expect(store.get(KEY, () => 0)).toBe(42);
      });
      subscribe(KEY, onChange);

      dispatchStorage({ key: KEY, newValue: JSON.stringify(42) });

      expect(onChange).toHaveBeenCalledOnce();
    });

    it('does not notify for events on other keys', () => {
      const onChange = vi.fn();
      subscribe(KEY, onChange);

      dispatchStorage({ key: 'other:key', newValue: JSON.stringify(999) });

      expect(onChange).not.toHaveBeenCalled();
    });

    it('does not notify for events on a different storage area', () => {
      const onChange = vi.fn();
      subscribe(KEY, onChange);

      window.dispatchEvent(
        new StorageEvent('storage', {
          key: KEY,
          newValue: JSON.stringify(999),
          storageArea: window.sessionStorage,
        }),
      );

      expect(onChange).not.toHaveBeenCalled();
    });

    it('notifies on key removal, and get() reverts to init()', () => {
      store.set(KEY, 1);
      const onChange = vi.fn(() => {
        expect(store.get(KEY, () => 'gone')).toBe('gone');
      });
      subscribe(KEY, onChange);

      dispatchStorage({ key: KEY, newValue: null });

      expect(onChange).toHaveBeenCalledOnce();
    });

    it('clears the cache and notifies all keys when storage is cleared', () => {
      store.set(KEY, 1);
      store.set('other:key', 2);
      const a = vi.fn();
      const b = vi.fn();
      subscribe(KEY, a);
      subscribe('other:key', b);

      // A `null`-key event signals another context called localStorage.clear().
      localStorage.clear();
      dispatchStorage({ key: null });

      expect(a).toHaveBeenCalledOnce();
      expect(b).toHaveBeenCalledOnce();
      expect(store.get(KEY, () => 'reset')).toBe('reset');
    });

    it('reports malformed JSON to onError, keeps the value, and does not notify', () => {
      store.set(KEY, 1);
      const onChange = vi.fn();
      const onError = vi.fn();
      subscribe(KEY, onChange, onError);

      dispatchStorage({ key: KEY, newValue: 'bad-json{{' });

      expect(onChange).not.toHaveBeenCalled();
      expect(onError).toHaveBeenCalledOnce();
      expect(onError.mock.calls[0][0]).toBeInstanceOf(SyntaxError);
      expect(store.get(KEY, () => 0)).toBe(1);
    });
  });

  describe('clearCache', () => {
    it('forces the next get() to re-read from storage', () => {
      localStorage.setItem(KEY, JSON.stringify(1));
      expect(store.get(KEY, () => 0)).toBe(1);

      // Mutate storage out-of-band; the cache still holds the old value.
      localStorage.setItem(KEY, JSON.stringify(2));
      expect(store.get(KEY, () => 0)).toBe(1);

      store.clearCache();
      expect(store.get(KEY, () => 0)).toBe(2);
    });
  });

  describe('LRU eviction on quota error', () => {
    it('evicts the least-recently-used key and retries the write', () => {
      const quotaStore = new LocalStorageStore(createQuotaStorage(2));
      quotaStore.set('a', 1);
      quotaStore.set('b', 2);

      quotaStore.set('c', 3);

      // 'a' was the oldest, so it is dropped to admit 'c'.
      expect(quotaStore.get('a', () => 'gone')).toBe('gone');
      expect(quotaStore.get('b', () => 0)).toBe(2);
      expect(quotaStore.get('c', () => 0)).toBe(3);
    });

    it('treats a read as recent, so a touched key survives a later write', () => {
      const quotaStore = new LocalStorageStore(createQuotaStorage(2));
      quotaStore.set('a', 1);
      quotaStore.set('b', 2);

      // Reading 'a' makes it most-recently-used; 'b' is now the eviction target.
      quotaStore.get('a', () => 0);
      quotaStore.set('c', 3);

      expect(quotaStore.get('a', () => 'gone')).toBe(1);
      expect(quotaStore.get('b', () => 'gone')).toBe('gone');
      expect(quotaStore.get('c', () => 0)).toBe(3);
    });

    it('never evicts a key with an active subscriber', () => {
      const quotaStore = new LocalStorageStore(createQuotaStorage(2));
      quotaStore.set('a', 1);
      quotaStore.set('b', 2);
      // 'a' is the least-recently-used, but pinning it forces 'b' out instead.
      const unsubscribe = quotaStore.subscribe('a', vi.fn());

      quotaStore.set('c', 3);

      expect(quotaStore.get('a', () => 'gone')).toBe(1);
      expect(quotaStore.get('b', () => 'gone')).toBe('gone');
      expect(quotaStore.get('c', () => 0)).toBe(3);
      unsubscribe();
    });

    it('reports the quota error and keeps the in-memory value when nothing is evictable', () => {
      const quotaStore = new LocalStorageStore(createQuotaStorage(1));
      const unsubscribe = quotaStore.subscribe('a', vi.fn());
      quotaStore.set('a', 1);
      const onError = vi.fn();

      quotaStore.set('b', 2, onError);

      // The only candidate ('a') is pinned, so the write can't be made to fit.
      expect(onError).toHaveBeenCalledOnce();
      expect(onError.mock.calls[0][0]).toBeInstanceOf(DOMException);
      // The write still updated the in-memory cache, even though it never persisted.
      expect(quotaStore.get('b', () => 0)).toBe(2);
      unsubscribe();
    });

    it('evicts several least-recently-used entries in one write until the value fits', () => {
      // Each small entry serializes to 11 bytes (1-char key + '"xxxxxxxx"'); the
      // budget holds four of them but not the 31-byte 'e', so a, b and c must go.
      const quotaStore = new LocalStorageStore(createByteQuotaStorage(50));
      quotaStore.set('a', 'x'.repeat(8));
      quotaStore.set('b', 'x'.repeat(8));
      quotaStore.set('c', 'x'.repeat(8));
      quotaStore.set('d', 'x'.repeat(8));

      quotaStore.set('e', 'y'.repeat(28));

      expect(quotaStore.get('a', () => 'gone')).toBe('gone');
      expect(quotaStore.get('b', () => 'gone')).toBe('gone');
      expect(quotaStore.get('c', () => 'gone')).toBe('gone');
      expect(quotaStore.get('d', () => 'gone')).toBe('x'.repeat(8));
      expect(quotaStore.get('e', () => 'gone')).toBe('y'.repeat(28));
    });

    it('does not attempt eviction for a non-quota write error', () => {
      const removeItem = vi.fn();
      const failingStorage: Storage = {
        length: 0,
        clear: vi.fn(),
        key: () => null,
        getItem: () => null,
        setItem: () => {
          throw new DOMException('blocked', 'SecurityError');
        },
        removeItem,
      };
      const onError = vi.fn();

      new LocalStorageStore(failingStorage).set('k', 1, onError);

      expect(onError).toHaveBeenCalledOnce();
      expect(removeItem).not.toHaveBeenCalled();
    });
  });

  describe('onError', () => {
    it('calls the per-call onError when a read cannot be parsed', () => {
      localStorage.setItem(KEY, 'not-json{{');
      const onError = vi.fn();

      expect(store.get(KEY, () => 'fallback', onError)).toBe('fallback');
      expect(onError).toHaveBeenCalledOnce();
      expect(onError.mock.calls[0][0]).toBeInstanceOf(SyntaxError);
    });

    it('calls the constructor onError when no per-call handler is given', () => {
      localStorage.setItem(KEY, 'not-json{{');
      const onError = vi.fn();
      const storeWithDefault = new LocalStorageStore(window.localStorage, { onError });

      expect(storeWithDefault.get(KEY, () => 'fallback')).toBe('fallback');
      expect(onError).toHaveBeenCalledOnce();
    });

    it('prefers the per-call onError over the constructor onError', () => {
      localStorage.setItem(KEY, 'not-json{{');
      const ctorOnError = vi.fn();
      const callOnError = vi.fn();
      const storeWithDefault = new LocalStorageStore(window.localStorage, {
        onError: ctorOnError,
      });

      storeWithDefault.get(KEY, () => 'fallback', callOnError);

      expect(callOnError).toHaveBeenCalledOnce();
      expect(ctorOnError).not.toHaveBeenCalled();
    });

    it('calls onError when setItem throws', () => {
      const onError = vi.fn();
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('QuotaExceededError');
      });

      store.set(KEY, 1, onError);

      expect(onError).toHaveBeenCalledOnce();
    });

    it('calls onError when removeItem throws', () => {
      const onError = vi.fn();
      vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
        throw new DOMException('SecurityError');
      });

      store.remove(KEY, onError);

      expect(onError).toHaveBeenCalledOnce();
    });

    it('falls back to the constructor onError for malformed cross-window events with no subscriber handler', () => {
      const onError = vi.fn();
      const storeWithDefault = new LocalStorageStore(window.localStorage, { onError });
      storeWithDefault.subscribe(KEY, vi.fn());

      window.dispatchEvent(
        new StorageEvent('storage', {
          key: KEY,
          newValue: 'bad-json{{',
          storageArea: localStorage,
        }),
      );

      expect(onError).toHaveBeenCalledOnce();
      expect(onError.mock.calls[0][0]).toBeInstanceOf(SyntaxError);
    });

    it('fires the shared default onError once for a malformed event with multiple subscribers', () => {
      const onError = vi.fn();
      const storeWithDefault = new LocalStorageStore(window.localStorage, { onError });
      const unsubscribes = [
        storeWithDefault.subscribe(KEY, vi.fn()),
        storeWithDefault.subscribe(KEY, vi.fn()),
        storeWithDefault.subscribe(KEY, vi.fn()),
      ];

      window.dispatchEvent(
        new StorageEvent('storage', {
          key: KEY,
          newValue: 'bad-json{{',
          storageArea: localStorage,
        }),
      );

      expect(onError).toHaveBeenCalledOnce();
      for (const unsubscribe of unsubscribes) {
        unsubscribe();
      }
    });

    it('routes a malformed event to each distinct per-subscriber onError once', () => {
      const handlerA = vi.fn();
      const handlerB = vi.fn();
      const unsubscribes = [
        subscribe(KEY, vi.fn(), handlerA),
        subscribe(KEY, vi.fn(), handlerA),
        subscribe(KEY, vi.fn(), handlerB),
      ];

      window.dispatchEvent(
        new StorageEvent('storage', {
          key: KEY,
          newValue: 'bad-json{{',
          storageArea: localStorage,
        }),
      );

      expect(handlerA).toHaveBeenCalledOnce();
      expect(handlerB).toHaveBeenCalledOnce();
      for (const unsubscribe of unsubscribes) {
        unsubscribe();
      }
    });
  });
});
