import { describe, expect, test, vi } from 'vitest';
import { createTestHooks } from './hooks_test_utils.ts';
import { ScopePool } from './scope_pool.ts';
import { useEffect } from './use_effect.ts';
import { useState } from './use_state.ts';

/** Stands in for a caller whose scopes are keyed only — the occupant never changes. */
const SAME = 'occupant';

describe('ScopePool', () => {
  test('creates a scope per key and reuses it across acquires', () => {
    const { hooks } = createTestHooks();
    const pool = new ScopePool<string>(hooks, 0, false);

    const first = pool.acquire('a', SAME);
    expect(pool.acquire('a', SAME)).toBe(first);
    expect(pool.acquire('b', SAME)).not.toBe(first);
    expect(pool.size).toBe(2);

    pool.dispose();
  });

  test('derives child ids from the parent and slot key', () => {
    const { hooks } = createTestHooks();
    const pool = new ScopePool<number>(hooks, 3, false);

    expect(pool.acquire(1, SAME).id).toBe(`${hooks.id}/$3[1]`);

    pool.dispose();
  });

  test('a new occupant wipes the scope hook state; the same one resumes over it', () => {
    const { hooks } = createTestHooks();
    const pool = new ScopePool<string>(hooks, 0, false);
    const seen: number[] = [];

    const run = (occupant: string, seed: number) => {
      pool.acquire('a', occupant).cycle(() => {
        const [value] = useState(seed);
        seen.push(value);
      });
    };

    run('first', 1);
    run('first', 2); // same occupant — useState keeps its original value
    run('second', 3); // new occupant — useState re-initializes from the new seed

    expect(seen).toEqual([1, 1, 3]);

    pool.dispose();
  });

  test('a scope whose cycle threw is reused untouched, so the retry resumes', () => {
    // The throw case: effects registered before the throw must not be
    // registered a second time by the retry.
    const { hooks } = createTestHooks();
    const pool = new ScopePool<string>(hooks, 0, false);
    const setups = vi.fn();
    let fail = true;

    const run = () =>
      pool.acquire('a', SAME).cycle(() => {
        useEffect(() => setups, []);
        if (fail) {
          throw new Error('suspended');
        }
      });

    expect(run).toThrow('suspended');
    expect(setups).not.toHaveBeenCalled();

    fail = false;
    run();

    pool.dispose();
    // One effect registered across both passes, torn down exactly once.
    expect(setups).toHaveBeenCalledTimes(1);
  });

  test('prune disposes and drops scopes that are no longer live', () => {
    const { hooks } = createTestHooks();
    const pool = new ScopePool<string>(hooks, 0, false);
    const cleanup = vi.fn();

    for (const key of ['a', 'b', 'c']) {
      pool.acquire(key, SAME).cycle(() => {
        useEffect(() => cleanup, []);
      });
    }

    const live = new Set(['b']);
    expect(pool.prune((key) => live.has(key))).toBe(true);
    expect(pool.size).toBe(1);
    expect(cleanup).toHaveBeenCalledTimes(2);

    // The survivor is intact, not rebuilt.
    const survivor = pool.acquire('b', SAME);
    expect(pool.size).toBe(1);
    expect(survivor).toBeDefined();

    pool.dispose();
    expect(cleanup).toHaveBeenCalledTimes(3);
  });

  test('prune reports false when every scope is still live', () => {
    const { hooks } = createTestHooks();
    const pool = new ScopePool<number>(hooks, 0, false);
    pool.acquire(0, SAME);
    pool.acquire(1, SAME);

    expect(pool.prune((index) => index < 2)).toBe(false);
    expect(pool.size).toBe(2);

    pool.dispose();
  });

  test('dispose tears every scope down and empties the pool', () => {
    const { hooks } = createTestHooks();
    const pool = new ScopePool<string>(hooks, 0, false);
    const cleanup = vi.fn();

    for (const key of ['a', 'b']) {
      pool.acquire(key, SAME).cycle(() => {
        useEffect(() => cleanup, []);
      });
    }

    pool.dispose();

    expect(cleanup).toHaveBeenCalledTimes(2);
    expect(pool.size).toBe(0);
  });
});
