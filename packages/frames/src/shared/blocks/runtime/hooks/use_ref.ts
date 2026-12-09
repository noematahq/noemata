import { getCurrentHooks } from './hooks_context.ts';

interface RefHookState<T> {
  ref: { current: T };
}

/**
 * Returns a mutable ref that persists across cycles. Mutations to
 * `.current` do not trigger re-resolve (no zone invalidation).
 *
 * Follows the same API as React's `useRef`.
 */
export function useRef<T>(initial: T): { current: T } {
  const hooks = getCurrentHooks();
  const slot = hooks.getHook<RefHookState<T>>('ref');

  if (!slot.state) {
    slot.state = { ref: { current: initial } };
  }

  return slot.state.ref;
}
