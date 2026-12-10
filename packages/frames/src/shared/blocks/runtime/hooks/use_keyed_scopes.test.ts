import { describe, expect, test, vi } from 'vitest';
import { createTestHooks } from './hooks_test_utils.ts';
import { UndeclaredScopeKeyError } from './hooks_errors.ts';
import { useEffect } from './use_effect.ts';
import { useMemo } from './use_memo.ts';
import { getCurrentHooks } from './hooks_context.ts';
import { useActivationScopes, useBranchScope, useKeyedScopes } from './use_keyed_scopes.ts';

describe('useKeyedScopes', () => {
  test('runs a callback in its key’s scope, reusing it across cycles', () => {
    const { hooks } = createTestHooks();
    let calls = 0;

    // One scope reused, not a new one per cycle: the `useMemo` inside keeps
    // hitting, so its value holds identity.
    const cycle = () =>
      hooks.cycle(() =>
        useKeyedScopes(['a']).run('a', () => {
          calls++;
          return useMemo(() => ({}), []);
        }),
      );

    const first = cycle();
    expect(cycle()).toBe(first);
    expect(calls).toBe(2);

    hooks.dispose();
  });

  test('drops a key’s scope on the cycle it leaves the declared set', () => {
    const { hooks } = createTestHooks();
    const cleanup = vi.fn();
    const register = () => useEffect(() => cleanup, []);

    const cycle = (keys: string[]) =>
      hooks.cycle(() => {
        const scopes = useKeyedScopes(keys);
        for (const key of keys) {
          scopes.run(key, register);
        }
      });

    cycle(['a', 'b']);
    expect(cleanup).toHaveBeenCalledTimes(0);

    cycle(['a']);
    expect(cleanup).toHaveBeenCalledTimes(1);

    hooks.dispose();
    expect(cleanup).toHaveBeenCalledTimes(2);
  });

  // The regression this design exists for: liveness is what the caller
  // declares, not what it happened to run. A memo skips the `run` for a key
  // that is still very much live.
  test('keeps a key alive while a memo skips its work', () => {
    const { hooks } = createTestHooks();
    const cleanup = vi.fn();
    const register = () => useEffect(() => cleanup, []);
    const stable = {};

    const cycle = () =>
      hooks.cycle(() => {
        const scopes = useKeyedScopes(['a']);
        useMemo(() => scopes.run('a', register), [stable]);
      });

    cycle();
    cycle();
    cycle();
    cycle();

    expect(cleanup).toHaveBeenCalledTimes(0);

    hooks.dispose();
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  test('running an undeclared key throws rather than churning its scope', () => {
    // Such a scope is pruned again next cycle, so its hooks would re-initialise
    // every render — state that quietly refuses to stick.
    const { hooks } = createTestHooks();

    expect(() => hooks.cycle(() => useKeyedScopes(['a']).run('b', () => null))).toThrow(
      UndeclaredScopeKeyError,
    );

    hooks.dispose();
  });

  test('a scope nested inside another keyed scope tracks its own keys', () => {
    // `useExtendedValues` runs its entries in a keyed scope whose callbacks
    // compile expressions that open further scopes, so nesting is a live path.
    const { hooks } = createTestHooks();
    const cleanup = vi.fn();
    const register = () => useEffect(() => cleanup, []);

    const cycle = (innerKeys: string[]) =>
      hooks.cycle(() =>
        useKeyedScopes(['outer']).run('outer', () => {
          const scopes = useKeyedScopes(innerKeys);
          for (const key of innerKeys) {
            scopes.run(key, register);
          }
        }),
      );

    cycle(['a', 'b']);
    expect(cleanup).toHaveBeenCalledTimes(0);

    cycle(['a']);
    expect(cleanup).toHaveBeenCalledTimes(1);

    hooks.dispose();
    expect(cleanup).toHaveBeenCalledTimes(2);
  });

  test('every scope goes when the owning hooks are disposed', () => {
    const { hooks } = createTestHooks();
    const cleanup = vi.fn();
    const register = () => useEffect(() => cleanup, []);

    hooks.cycle(() => {
      const scopes = useKeyedScopes(['a', 'b']);
      scopes.run('a', register);
      scopes.run('b', register);
    });

    hooks.dispose();
    expect(cleanup).toHaveBeenCalledTimes(2);
  });
});

describe('useBranchScope', () => {
  test('disposes the branch it leaves, and starts the new one fresh', () => {
    const { hooks } = createTestHooks();
    const cleanup = vi.fn();
    const register = () => useEffect(() => cleanup, []);
    let initialised = 0;

    const cycle = (branch: string) =>
      hooks.cycle(() =>
        useBranchScope(branch).run(() => {
          register();
          useMemo(() => ++initialised, []);
        }),
      );

    cycle('on');
    cycle('on');
    expect(initialised).toBe(1);
    expect(cleanup).toHaveBeenCalledTimes(0);

    cycle('off');
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(initialised).toBe(2);

    // Back again: the first branch was disposed, so it initialises from scratch.
    cycle('on');
    expect(cleanup).toHaveBeenCalledTimes(2);
    expect(initialised).toBe(3);

    hooks.dispose();
  });
});

describe('useActivationScopes', () => {
  test('settles each scope on its own tasks and cancels them when its key is dropped', async () => {
    const { hooks, zone } = createTestHooks();
    let release = (): void => {};
    const started: { signal: AbortSignal | null } = { signal: null };
    const parentTask = zone.run(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const cycle = (keys: string[], start: boolean) =>
      hooks.cycle(() => {
        const scopes = useActivationScopes(keys);
        return keys.map((key) =>
          scopes.run(key, () => {
            const scopeZone = getCurrentHooks().zone;
            if (start) {
              void scopeZone.run(({ signal }: { signal: AbortSignal }) => {
                started.signal = signal;
                return new Promise<void>(() => {});
              });
            }
            return scopeZone.isSettled();
          }),
        );
      });

    const idle = cycle(['a'], false);
    const running = cycle(['a', 'b'], true);
    const parentSettled = zone.isSettled();
    cycle([], false);
    release();
    await parentTask;

    expect({
      idle,
      running,
      parentSettled,
      aborted: started.signal?.aborted,
      settledAfterDrop: zone.isSettled(),
    }).toEqual({
      idle: [true],
      running: [false, false],
      parentSettled: false,
      aborted: true,
      settledAfterDrop: true,
    });
    hooks.dispose();
  });
});
