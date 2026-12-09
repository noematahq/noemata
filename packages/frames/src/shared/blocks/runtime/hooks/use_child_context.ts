import type { Context } from '../context/context.ts';
import type { ReadableContext } from '../context/readable_context.ts';
import { getCurrentHooks } from './hooks_context.ts';
import { useEffect } from './use_effect.ts';
import { useMemo } from './use_memo.ts';

/**
 * Creates and returns a child Context. The child is memoized — the same
 * `Context` instance is returned across cycles — and disposed on unmount.
 *
 * @param parent The context to descend from; defaults to the current hooks
 *   context, which is what a block reducer wants. A hook that compiles under a
 *   context it was *handed* passes that context, since hooks resolve against
 *   the node's scope — for an entry in a `@block/context`'s `extend` those
 *   differ.
 */
export function useChildContext(parent?: ReadableContext): Context {
  const hooks = getCurrentHooks();
  const from = parent ?? hooks.context;

  const child = useMemo(() => {
    return from.createChild() as Context;
  }, [from]);

  useEffect(() => {
    return () => {
      child.dispose();
    };
  }, [child]);

  return child;
}
