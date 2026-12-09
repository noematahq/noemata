import { EMPTY } from 'rxjs';
import { describe, it, expect, vi } from 'vitest';
import { createCommandStore } from './command_store.ts';

describe('CommandStore', () => {
  describe('registerCommand', () => {
    it('adds a command and notifies subscribers', () => {
      const store = createCommandStore();
      const listener = vi.fn();
      store.subscribe(listener);

      store.registerCommand({
        id: 'test:hello',
        label: 'Hello',
        execute: () => {},
      });

      expect(listener).toHaveBeenCalledOnce();

      const snapshot = store.getSnapshot();
      expect([...snapshot.commands.keys()]).toEqual(['test:hello']);
    });

    it('returns an unregister function that removes the command', () => {
      const store = createCommandStore();
      const listener = vi.fn();

      const unregister = store.registerCommand({
        id: 'test:remove',
        label: 'Remove me',
        execute: () => {},
      });

      store.subscribe(listener);
      unregister();

      expect(listener).toHaveBeenCalledOnce();
      expect([...store.getSnapshot().commands.keys()]).toEqual([]);
    });

    it('overwrites a command with the same id', () => {
      const store = createCommandStore();

      store.registerCommand({ id: 'dup', label: 'First', execute: () => {} });
      store.registerCommand({ id: 'dup', label: 'Second', execute: () => {} });

      const snapshot = store.getSnapshot();
      expect(snapshot.commands.get('dup')?.label).toBe('Second');
    });
  });

  describe('registerProvider', () => {
    it('adds a provider and notifies subscribers', () => {
      const store = createCommandStore();
      const listener = vi.fn();
      store.subscribe(listener);

      store.registerProvider(() => EMPTY);

      expect(listener).toHaveBeenCalledOnce();
      expect(store.getSnapshot().providers.size).toBe(1);
    });

    it('returns an unregister function that removes the provider', () => {
      const store = createCommandStore();
      const unregister = store.registerProvider(() => EMPTY);

      unregister();

      expect(store.getSnapshot().providers.size).toBe(0);
    });
  });

  describe('snapshot identity', () => {
    it('produces a new snapshot reference on mutation', () => {
      const store = createCommandStore();
      const snap1 = store.getSnapshot();

      store.registerCommand({ id: 'a', label: 'A', execute: () => {} });
      const snap2 = store.getSnapshot();

      expect(snap1).not.toBe(snap2);
    });

    it('returns the same snapshot reference between mutations', () => {
      const store = createCommandStore();
      store.registerCommand({ id: 'a', label: 'A', execute: () => {} });

      const snap1 = store.getSnapshot();
      const snap2 = store.getSnapshot();

      expect(snap1).toBe(snap2);
    });
  });

  describe('subscribe', () => {
    it('returns an unsubscribe function', () => {
      const store = createCommandStore();
      const listener = vi.fn();
      const unsubscribe = store.subscribe(listener);

      unsubscribe();

      store.registerCommand({ id: 'x', label: 'X', execute: () => {} });
      expect(listener).not.toHaveBeenCalled();
    });
  });
});
