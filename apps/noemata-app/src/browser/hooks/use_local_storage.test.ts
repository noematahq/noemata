// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { localStorageStore } from '@noemata/frames/shared/blocks/runtime/state/local_storage_store.ts';
import { useLocalStorage } from './use_local_storage.ts';

const KEY = 'test:key';

beforeEach(() => {
  localStorage.clear();
  // The hook delegates to the shared singleton, whose in-memory cache persists
  // across tests — drop it so each test reads fresh from localStorage.
  localStorageStore.clearCache();
  vi.restoreAllMocks();
});

afterEach(() => {
  localStorage.clear();
});

describe('useLocalStorage', () => {
  describe('initialisation', () => {
    it('returns the init() value when the key is absent', () => {
      const { result } = renderHook(() => useLocalStorage(KEY, () => 42));
      expect(result.current[0]).toBe(42);
    });

    it('returns the stored value when the key already exists', () => {
      localStorage.setItem(KEY, JSON.stringify(99));
      const { result } = renderHook(() => useLocalStorage(KEY, () => 42));
      expect(result.current[0]).toBe(99);
    });

    it('returns init() and does not throw when the stored JSON is malformed', () => {
      localStorage.setItem(KEY, 'not-json{{');
      const { result } = renderHook(() => useLocalStorage(KEY, () => 'default'));
      expect(result.current[0]).toBe('default');
    });

    it('works with object values', () => {
      const init = () => ({ a: 1, b: 'hello' });
      const { result } = renderHook(() => useLocalStorage(KEY, init));
      expect(result.current[0]).toEqual({ a: 1, b: 'hello' });
    });

    it('keeps a stable object reference for an absent key across re-renders', () => {
      const { result, rerender } = renderHook(() => useLocalStorage(KEY, () => ({ a: 1 })));
      const first = result.current[0];
      rerender();
      expect(result.current[0]).toBe(first);
    });
  });

  describe('set', () => {
    it('updates the in-memory state', async () => {
      const { result } = renderHook(() => useLocalStorage(KEY, () => 0));

      await act(async () => {
        result.current[1](7);
      });

      expect(result.current[0]).toBe(7);
    });

    it('persists the new value to localStorage', async () => {
      const { result } = renderHook(() => useLocalStorage(KEY, () => 0));

      await act(async () => {
        result.current[1](7);
      });

      expect(JSON.parse(localStorage.getItem(KEY)!)).toBe(7);
    });

    it('accepts a functional updater', async () => {
      const { result } = renderHook(() => useLocalStorage(KEY, () => 10));

      await act(async () => {
        result.current[1]((prev) => prev + 5);
      });

      expect(result.current[0]).toBe(15);
      expect(JSON.parse(localStorage.getItem(KEY)!)).toBe(15);
    });

    it('merges object values via functional updater', async () => {
      const { result } = renderHook(() => useLocalStorage(KEY, () => ({ x: 1, y: 2 })));

      await act(async () => {
        result.current[1]((prev) => ({ ...prev, y: 99 }));
      });

      expect(result.current[0]).toEqual({ x: 1, y: 99 });
    });
  });

  describe('key change', () => {
    it('re-reads from storage when the key changes', async () => {
      localStorage.setItem('key:a', JSON.stringify('value-a'));
      localStorage.setItem('key:b', JSON.stringify('value-b'));

      const { result, rerender } = renderHook(
        ({ k }: { k: string }) => useLocalStorage(k, () => 'default'),
        { initialProps: { k: 'key:a' } },
      );

      expect(result.current[0]).toBe('value-a');

      await act(async () => {
        rerender({ k: 'key:b' });
      });

      expect(result.current[0]).toBe('value-b');
    });

    it('uses init() for the new key when no value is stored', async () => {
      localStorage.setItem('key:a', JSON.stringify('value-a'));

      const { result, rerender } = renderHook(
        ({ k }: { k: string }) => useLocalStorage(k, () => 'init'),
        { initialProps: { k: 'key:a' } },
      );

      await act(async () => {
        rerender({ k: 'key:missing' });
      });

      expect(result.current[0]).toBe('init');
    });
  });

  describe('store-driven updates', () => {
    it('does not update state for events on other keys', async () => {
      const { result } = renderHook(() => useLocalStorage(KEY, () => 1));

      await act(async () => {
        window.dispatchEvent(
          new StorageEvent('storage', {
            key: 'other:key',
            newValue: JSON.stringify(999),
            storageArea: localStorage,
          }),
        );
      });

      expect(result.current[0]).toBe(1);
    });

    it('updates state when a storage event arrives for the same key', async () => {
      const { result } = renderHook(() => useLocalStorage(KEY, () => 1));

      await act(async () => {
        window.dispatchEvent(
          new StorageEvent('storage', {
            key: KEY,
            newValue: JSON.stringify(42),
            storageArea: localStorage,
          }),
        );
      });

      expect(result.current[0]).toBe(42);
    });

    it('reverts to init() when the key is removed via storage event', async () => {
      localStorage.setItem(KEY, JSON.stringify(99));
      const { result } = renderHook(() => useLocalStorage(KEY, () => 0));

      await act(async () => {
        window.dispatchEvent(
          new StorageEvent('storage', {
            key: KEY,
            newValue: null,
            storageArea: localStorage,
          }),
        );
      });

      expect(result.current[0]).toBe(0);
    });

    it('updates state when another hook instance on the same key writes', async () => {
      const a = renderHook(() => useLocalStorage(KEY, () => 0));
      const b = renderHook(() => useLocalStorage(KEY, () => 0));

      await act(async () => {
        b.result.current[1](7);
      });

      expect(a.result.current[0]).toBe(7);
      expect(b.result.current[0]).toBe(7);
    });
  });

  describe('onError', () => {
    it('calls onError when the stored value cannot be parsed', () => {
      localStorage.setItem(KEY, 'not-json{{');
      const onError = vi.fn();

      renderHook(() => useLocalStorage(KEY, () => 'fallback', { onError }));

      expect(onError).toHaveBeenCalled();
      for (const call of onError.mock.calls) {
        expect(call[0]).toBeInstanceOf(SyntaxError);
      }
    });

    it('calls onError when localStorage.setItem throws', async () => {
      const onError = vi.fn();
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('QuotaExceededError');
      });

      const { result } = renderHook(() => useLocalStorage(KEY, () => 0, { onError }));

      await act(async () => {
        result.current[1](1);
      });

      expect(onError).toHaveBeenCalledOnce();
    });

    it('calls onError and ignores a malformed storage event', async () => {
      const onError = vi.fn();
      const { result } = renderHook(() => useLocalStorage(KEY, () => 1, { onError }));

      await act(async () => {
        window.dispatchEvent(
          new StorageEvent('storage', {
            key: KEY,
            newValue: 'bad-json{{',
            storageArea: localStorage,
          }),
        );
      });

      expect(onError).toHaveBeenCalledOnce();
      // State should remain unchanged
      expect(result.current[0]).toBe(1);
    });

    it('still returns init() when read fails and onError is provided', () => {
      localStorage.setItem(KEY, 'bad{');
      const onError = vi.fn();

      const { result } = renderHook(() => useLocalStorage(KEY, () => 'safe', { onError }));

      expect(result.current[0]).toBe('safe');
      expect(onError).toHaveBeenCalled();
      for (const call of onError.mock.calls) {
        expect(call[0]).toBeInstanceOf(SyntaxError);
      }
    });
  });
});
