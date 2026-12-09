import { describe, it, expect, vi } from 'vitest';
import { createDepthStore } from './depth_store.ts';

describe('createDepthStore', () => {
  describe('getSnapshot', () => {
    it('returns an empty array when no entries have been set', () => {
      const store = createDepthStore<string>();
      expect(store.getSnapshot()).toEqual([]);
    });

    it('returns entries in depth order', () => {
      const store = createDepthStore<string>();
      store.set(2, 'c');
      store.set(0, 'a');
      store.set(1, 'b');
      expect(store.getSnapshot()).toEqual(['a', 'b', 'c']);
    });

    it('omits gaps when an intermediate depth is missing', () => {
      const store = createDepthStore<string>();
      store.set(0, 'root');
      store.set(2, 'grandchild');
      // depth 1 is absent — only entries up to the max depth are included
      expect(store.getSnapshot()).toEqual(['root', 'grandchild']);
    });

    it('reflects only entries up to the maximum registered depth', () => {
      const store = createDepthStore<string>();
      store.set(0, 'a');
      store.set(1, 'b');
      store.delete(1);
      expect(store.getSnapshot()).toEqual(['a']);
    });
  });

  describe('set', () => {
    it('notifies subscribers on each set', () => {
      const store = createDepthStore<string>();
      const listener = vi.fn();
      store.subscribe(listener);

      store.set(0, 'hello');
      expect(listener).toHaveBeenCalledTimes(1);

      store.set(1, 'world');
      expect(listener).toHaveBeenCalledTimes(2);
    });

    it('overwrites the existing entry at the same depth', () => {
      const store = createDepthStore<string>();
      store.set(0, 'first');
      store.set(0, 'second');
      expect(store.getSnapshot()).toEqual(['second']);
    });
  });

  describe('delete', () => {
    it('notifies subscribers on delete', () => {
      const store = createDepthStore<string>();
      const listener = vi.fn();
      store.set(0, 'a');
      store.subscribe(listener);

      store.delete(0);
      expect(listener).toHaveBeenCalledTimes(1);
    });

    it('removes the entry from the snapshot', () => {
      const store = createDepthStore<string>();
      store.set(0, 'a');
      store.set(1, 'b');
      store.delete(0);
      expect(store.getSnapshot()).toEqual(['b']);
    });

    it('is a no-op for depths that were never set', () => {
      const store = createDepthStore<string>();
      const listener = vi.fn();
      store.subscribe(listener);

      store.delete(99);
      expect(listener).toHaveBeenCalledTimes(1);
      expect(store.getSnapshot()).toEqual([]);
    });
  });

  describe('peek', () => {
    it('returns the entry at a given depth without subscribing', () => {
      const store = createDepthStore<string>();
      const listener = vi.fn();
      store.subscribe(listener);
      store.set(2, 'value');

      expect(store.peek(2)).toBe('value');
      expect(store.peek(0)).toBeUndefined();
      // peek itself does not notify
      expect(listener).toHaveBeenCalledTimes(1);
    });
  });

  describe('subscribe', () => {
    it('returns an unsubscribe function that stops notifications', () => {
      const store = createDepthStore<string>();
      const listener = vi.fn();
      const unsubscribe = store.subscribe(listener);

      store.set(0, 'a');
      expect(listener).toHaveBeenCalledTimes(1);

      unsubscribe();
      store.set(1, 'b');
      expect(listener).toHaveBeenCalledTimes(1); // no further calls
    });

    it('supports multiple independent subscribers', () => {
      const store = createDepthStore<string>();
      const a = vi.fn();
      const b = vi.fn();
      store.subscribe(a);
      store.subscribe(b);

      store.set(0, 'x');
      expect(a).toHaveBeenCalledTimes(1);
      expect(b).toHaveBeenCalledTimes(1);
    });
  });

  describe('snapshot identity', () => {
    it('returns the same reference when nothing has changed', () => {
      const store = createDepthStore<string>();
      store.set(0, 'a');
      const snap1 = store.getSnapshot();
      const snap2 = store.getSnapshot();
      expect(snap1).toBe(snap2);
    });

    it('returns a new reference after a mutation', () => {
      const store = createDepthStore<string>();
      store.set(0, 'a');
      const snap1 = store.getSnapshot();
      store.set(1, 'b');
      const snap2 = store.getSnapshot();
      expect(snap1).not.toBe(snap2);
    });
  });
});
