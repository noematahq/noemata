import { depsEqual } from './deps_equal.ts';
import { getCurrentHooks } from './hooks_context.ts';

/**
 * Memoizes a computed value. The callback re-runs only when deps
 * change (shallow comparison).
 *
 * The callback runs in a child scope, so nested hooks are allowed
 * and are tracked independently of the parent.
 */
export function useMemo<T>(cb: () => T, deps: unknown[]): T {
  const hooks = getCurrentHooks();
  const slot = hooks.getHook<T>('memo');

  if (slot.deps !== undefined && depsEqual(slot.deps, deps)) {
    // `deps` is set together with `state` once the callback has returned.
    return slot.state as T;
  }

  const value = hooks.cycleChild(slot, cb);
  slot.state = value;
  slot.deps = deps;
  return value;
}
