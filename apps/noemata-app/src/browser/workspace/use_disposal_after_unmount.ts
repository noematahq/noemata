import { useEffect, useRef } from 'react';

/**
 * What a provider disposes after it left the tree. A node host is disposed
 * before the frame store whose nodes it reads.
 */
export type DisposalOrder = 'node_host' | 'frame_store';

/**
 * Calls `dispose(value)` after `value` left the tree: at unmount, and when a
 * render passes another value. React StrictMode replays the effect of a value
 * that stays in the tree, so the cleanup defers the disposal and skips it when
 * the effect ran again. `dispose` is a function that does not change between
 * renders.
 *
 * The cleanups of one commit run before the first deferred disposal, and the
 * cleanup of a provider runs before those of its descendants. A node host
 * defers by one microtask and a frame store by two, so every node host of the
 * commit is disposed before the store.
 */
export function useDisposalAfterUnmount<T>(
  value: T,
  dispose: (value: T) => void,
  order: DisposalOrder,
): void {
  const mounted = useRef<T | null>(null);
  useEffect(() => {
    mounted.current = value;
    return () => {
      mounted.current = null;
      const disposeUnlessMounted = (): void => {
        if (mounted.current !== value) {
          dispose(value);
        }
      };
      queueMicrotask(
        order === 'frame_store' ? () => queueMicrotask(disposeUnlessMounted) : disposeUnlessMounted,
      );
    };
  }, [value, dispose, order]);
}
