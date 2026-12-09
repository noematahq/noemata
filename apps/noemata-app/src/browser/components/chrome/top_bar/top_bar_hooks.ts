import { useCallback, useContext, useEffect, useSyncExternalStore } from 'react';
import { type DepthStore } from '../../util/depth_store.ts';
import { StoreContext, DepthContext, type TopBarStores } from './top_bar_context.tsx';

export { DepthContext };

/**
 * Registers `value` at the current `TopBarScope` depth and removes it on
 * unmount. A registration at a greater depth takes precedence.
 */
export function useDepthRegistration<T>(store: DepthStore<T>, value: T): void {
  const depth = useContext(DepthContext);
  useEffect(() => {
    store.set(depth, value);
    return () => store.delete(depth);
  }, [store, depth, value]);
}

/** Returns the nearest `TopBarProvider`'s stores, throwing if none is found. */
export function useStores(): TopBarStores {
  const stores = useContext(StoreContext);
  if (!stores) {
    throw new Error('TopBarScope must be used within a TopBarProvider');
  }
  return stores;
}

/**
 * Subscribes to a store and returns its current snapshot, compatible with
 * concurrent React rendering via `useSyncExternalStore`.
 */
export function useStoreSnapshot<T>(store: DepthStore<T>): T[] {
  const subscribe = useCallback((cb: () => void) => store.subscribe(cb), [store]);
  const getSnapshot = useCallback(() => store.getSnapshot(), [store]);
  return useSyncExternalStore(subscribe, getSnapshot);
}
