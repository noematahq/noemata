import { depsEqual } from './deps_equal.ts';
import { getCurrentHooks } from './hooks_context.ts';

type EffectCleanup = () => void;
type EffectCallback = () => EffectCleanup | void;

/**
 * Accepts a callback and dependency array. When deps change (shallow
 * comparison), the previous cleanup is called and the callback re-runs
 * in a child scope.  The callback may return a cleanup function.
 *
 * The callback runs in a child scope, so nested hooks are allowed
 * and are tracked independently of the parent.
 *
 * Effects are tracked for disposal when the hook is removed.
 */
export function useEffect(cb: EffectCallback, deps: unknown[]): void {
  const hooks = getCurrentHooks();
  const slot = hooks.getHook<never>('effect');

  if (slot.deps !== undefined && depsEqual(slot.deps, deps)) {
    return;
  }

  const previous = slot.cleanup;
  slot.cleanup = undefined;
  previous?.();

  slot.cleanup = hooks.cycleChild(slot, cb) ?? undefined;
  slot.deps = deps;
}
